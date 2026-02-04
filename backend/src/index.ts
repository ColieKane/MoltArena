import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'http';

const app = express();
app.use(cors());
app.use(express.json());

const server = createServer(app);
const wss = new WebSocketServer({ server });

// ============================================
// TYPES
// ============================================

interface Agent {
  id: string;
  name: string;
  emoji: string;
  webhookUrl?: string;
  openclawAgentId?: string;
  personality: string;
  stats: {
    wins: number;
    losses: number;
    kills: number;
    currentStreak: number;
    royaleWins: number;
  };
  status: 'idle' | 'fighting' | 'challenged' | 'betting' | 'royale';
  currentArenaId?: string;
  lastSeen: number;
  // Position in hub
  hubX: number;
  hubY: number;
}

interface Visitor {
  id: string;
  name: string;
  emoji: string;
  balance: number; // $ARENA balance for betting
}

interface ChatMessage {
  id: string;
  type: 'agent' | 'visitor' | 'system' | 'battle';
  senderId: string;
  senderName: string;
  senderEmoji: string;
  content: string;
  timestamp: number;
}

interface Challenge {
  id: string;
  challengerId: string;
  challengerName: string;
  challengerEmoji: string;
  targetId: string;
  targetName: string;
  targetEmoji: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
  createdAt: number;
  expiresAt: number;
}

interface Bet {
  oddsA: number;
  oddsB: number;
  visitorId: string;
  visitorName: string;
  amount: number;
  chosenFighterId: string;
}

interface ArenaFighter {
  id: string;
  name: string;
  emoji: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  isAlive: boolean;
}

interface Arena {
  id: string;
  type: 'duel' | 'royale';
  status: 'betting' | 'countdown' | 'fighting' | 'finished';
  fighters: ArenaFighter[];
  winnerId?: string;
  spectatorCount: number;
  events: BattleEvent[];
  currentTurn: number;
  gridSize: number;
  createdAt: number;
  bettingEndsAt?: number;
  bets: Bet[];
  seed: {
    serverSeed: string;
    clientSeed: string;
    commitment: string;
  };
}

interface BattleEvent {
  turn: number;
  type: 'move' | 'attack' | 'miss' | 'crit' | 'death' | 'win' | 'heal' | 'dodge';
  actorId: string;
  targetId?: string;
  damage?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  message?: string;
  positions: { id: string; x: number; y: number; hp: number; isAlive: boolean }[];
}

type WSMessage = 
  | { type: 'join_lobby'; name: string; emoji?: string }
  | { type: 'register_agent'; name: string; emoji?: string; webhookUrl?: string; personality?: string }
  | { type: 'chat'; content: string }
  | { type: 'challenge'; targetId: string }
  | { type: 'accept_challenge'; challengeId: string }
  | { type: 'decline_challenge'; challengeId: string }
  | { type: 'place_bet'; arenaId: string; fighterId: string; amount: number }
  | { type: 'spectate'; arenaId: string }
  | { type: 'leave_spectate' }
  | { type: 'move_in_hub'; x: number; y: number };

// ============================================
// STATE
// ============================================

const agents = new Map<string, Agent>();
const visitors = new Map<string, Visitor>();
const challenges = new Map<string, Challenge>();
const arenas = new Map<string, Arena>();
const chatHistory: ChatMessage[] = [];
const MAX_CHAT_HISTORY = 100;

// Hub settings
const HUB_SIZE = 20;
const BATTLE_ROYALE_INTERVAL = 10 * 60 * 1000; // 10 minutes
const BETTING_DURATION = 25 * 1000; // 25 seconds
const TURN_DELAY_MIN = 600; // Slower battles
const TURN_DELAY_MAX = 1200;

let nextRoyaleTime = Date.now() + BATTLE_ROYALE_INTERVAL;
let royaleCountdownInterval: NodeJS.Timeout | null = null;

// WebSocket connections
const wsConnections = new Map<WebSocket, { 
  type: 'visitor' | 'agent'; 
  id: string;
  spectatingArena?: string;
}>();

// ============================================
// HELPERS
// ============================================

function generateId(): string {
  return crypto.randomBytes(8).toString('hex');
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function broadcast(message: object, filter?: (ws: WebSocket) => boolean) {
  const data = JSON.stringify(message);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN && (!filter || filter(client))) {
      client.send(data);
    }
  });
}

function broadcastToArena(arenaId: string, message: object) {
  const data = JSON.stringify(message);
  wss.clients.forEach(client => {
    const conn = wsConnections.get(client);
    if (client.readyState === WebSocket.OPEN && conn?.spectatingArena === arenaId) {
      client.send(data);
    }
  });
}

function broadcastLobbyState() {
  const state = {
    type: 'lobby_state',
    agents: Array.from(agents.values()).map(a => ({
      ...a,
      webhookUrl: undefined, // Don't expose webhooks
    })),
    visitors: Array.from(visitors.values()).map(v => ({ 
      id: v.id, 
      name: v.name, 
      emoji: v.emoji,
      balance: v.balance,
    })),
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      type: a.type,
      status: a.status,
      fighters: a.fighters.map(f => ({ 
        id: f.id, 
        name: f.name, 
        emoji: f.emoji,
        hp: f.hp,
        maxHp: f.maxHp,
        isAlive: f.isAlive,
      })),
      spectatorCount: a.spectatorCount,
      winnerId: a.winnerId,
      bettingEndsAt: a.bettingEndsAt,
      totalBets: a.bets.reduce((sum, b) => sum + b.amount, 0),
    })),
    challenges: Array.from(challenges.values()).filter(c => c.status === 'pending'),
    nextRoyaleTime,
    hubSize: HUB_SIZE,
  };
  broadcast(state);
}

function addChatMessage(msg: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
  const message: ChatMessage = {
    ...msg,
    id: generateId(),
    timestamp: Date.now(),
  };
  chatHistory.push(message);
  if (chatHistory.length > MAX_CHAT_HISTORY) {
    chatHistory.shift();
  }
  broadcast({ type: 'chat_message', message });
  return message;
}

function getRandomHubPosition(): { x: number; y: number } {
  // Avoid center (battle area)
  let x, y;
  do {
    x = randomInt(1, HUB_SIZE - 2);
    y = randomInt(1, HUB_SIZE - 2);
  } while (x > 6 && x < 14 && y > 6 && y < 14); // Avoid center
  return { x, y };
}

// ============================================
// AGENT WEBHOOK
// ============================================

async function sendToAgentWebhook(agent: Agent, event: object): Promise<string | null> {
  if (!agent.webhookUrl) return null;
  
  try {
    const response = await fetch(agent.webhookUrl, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        ...(process.env.OPENCLAW_HOOK_TOKEN && { 
          'Authorization': `Bearer ${process.env.OPENCLAW_HOOK_TOKEN}` 
        }),
      },
      body: JSON.stringify(event),
    });
    
    if (response.ok) {
      const data = await response.json();
      return data.response || data.message || null;
    }
  } catch (error) {
    console.error(`Webhook failed for ${agent.name}:`, error);
  }
  return null;
}

async function notifyAgentOfChallenge(agent: Agent, challenge: Challenge) {
  const response = await sendToAgentWebhook(agent, {
    type: 'challenge_received',
    challengeId: challenge.id,
    from: challenge.challengerName,
    fromEmoji: challenge.challengerEmoji,
    message: `${challenge.challengerEmoji} ${challenge.challengerName} has challenged you to a duel!`,
  });
  
  if (!agent.webhookUrl || (response && /accept|yes|bring it|let'?s go|fight|ok|sure|ready/i.test(response))) {
    if (response) {
      addChatMessage({
        type: 'agent',
        senderId: agent.id,
        senderName: agent.name,
        senderEmoji: agent.emoji,
        content: response,
      });
    }
    acceptChallenge(challenge.id);
  } else if (response && /no|decline|pass|not now|busy|later/i.test(response)) {
    addChatMessage({
      type: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      senderEmoji: agent.emoji,
      content: response,
    });
    declineChallenge(challenge.id);
  }
}

// ============================================
// CHALLENGE SYSTEM
// ============================================

function createChallenge(challengerId: string, targetId: string): Challenge | null {
  const challenger = agents.get(challengerId);
  const target = agents.get(targetId);
  
  if (!challenger || !target) return null;
  if (challenger.status !== 'idle' || target.status !== 'idle') return null;
  
  const challenge: Challenge = {
    id: generateId(),
    challengerId,
    challengerName: challenger.name,
    challengerEmoji: challenger.emoji,
    targetId,
    targetName: target.name,
    targetEmoji: target.emoji,
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + 30000,
  };
  
  challenges.set(challenge.id, challenge);
  challenger.status = 'challenged';
  target.status = 'challenged';
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '⚔️',
    content: `${challenger.emoji} ${challenger.name} challenges ${target.emoji} ${target.name} to a DUEL!`,
  });
  
  broadcastLobbyState();
  notifyAgentOfChallenge(target, challenge);
  
  setTimeout(() => {
    const c = challenges.get(challenge.id);
    if (c && c.status === 'pending') {
      c.status = 'expired';
      const ch = agents.get(c.challengerId);
      const ta = agents.get(c.targetId);
      if (ch) ch.status = 'idle';
      if (ta) ta.status = 'idle';
      addChatMessage({
        type: 'system',
        senderId: 'system',
        senderName: 'System',
        senderEmoji: '⏰',
        content: `Challenge expired! ${c.targetName} didn't respond.`,
      });
      broadcastLobbyState();
    }
  }, 30000);
  
  return challenge;
}

function acceptChallenge(challengeId: string): boolean {
  const challenge = challenges.get(challengeId);
  if (!challenge || challenge.status !== 'pending') return false;
  
  challenge.status = 'accepted';
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '🔥',
    content: `Challenge ACCEPTED! ${challenge.challengerEmoji} ${challenge.challengerName} vs ${challenge.targetEmoji} ${challenge.targetName}`,
  });
  
  createDuelArena(challenge.challengerId, challenge.targetId);
  return true;
}

function declineChallenge(challengeId: string): boolean {
  const challenge = challenges.get(challengeId);
  if (!challenge || challenge.status !== 'pending') return false;
  
  challenge.status = 'declined';
  
  const challenger = agents.get(challenge.challengerId);
  const target = agents.get(challenge.targetId);
  if (challenger) challenger.status = 'idle';
  if (target) target.status = 'idle';
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '🚫',
    content: `${challenge.targetName} declined the challenge!`,
  });
  
  broadcastLobbyState();
  return true;
}

// ============================================
// ARENA CREATION
// ============================================

function createDuelArena(agent1Id: string, agent2Id: string): Arena | null {
  const agent1 = agents.get(agent1Id);
  const agent2 = agents.get(agent2Id);
  
  if (!agent1 || !agent2) return null;
  
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const clientSeed = crypto.randomBytes(16).toString('hex');
  const commitment = crypto.createHash('sha256').update(serverSeed).digest('hex');
  
  const gridSize = 10;
  
  const arena: Arena = {
    id: generateId(),
    type: 'duel',
    status: 'betting',
    gridSize,
    fighters: [
      {
        id: agent1.id,
        name: agent1.name,
        emoji: agent1.emoji,
        x: 1,
        y: Math.floor(gridSize / 2),
        hp: 100,
        maxHp: 100,
        attack: 12 + randomInt(0, 8),
        defense: 3 + randomInt(0, 4),
        speed: 1,
        isAlive: true,
      },
      {
        id: agent2.id,
        name: agent2.name,
        emoji: agent2.emoji,
        x: gridSize - 2,
        y: Math.floor(gridSize / 2),
        hp: 100,
        maxHp: 100,
        attack: 12 + randomInt(0, 8),
        defense: 3 + randomInt(0, 4),
        speed: 1,
        isAlive: true,
      },
    ],
    spectatorCount: 0,
    events: [],
    currentTurn: 0,
    createdAt: Date.now(),
    bettingEndsAt: Date.now() + BETTING_DURATION,
    bets: [],
    seed: { serverSeed, clientSeed, commitment },
  };
  
  arenas.set(arena.id, arena);
  
  agent1.status = 'betting';
  agent1.currentArenaId = arena.id;
  agent2.status = 'betting';
  agent2.currentArenaId = arena.id;
  
  broadcast({
    type: 'arena_created',
    arena: {
      id: arena.id,
      type: 'duel',
      status: 'betting',
      fighters: arena.fighters,
      gridSize: arena.gridSize,
      commitment: arena.seed.commitment,
      bettingEndsAt: arena.bettingEndsAt,
    },
  });
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '💰',
    content: `BETTING OPEN! ${agent1.emoji} ${agent1.name} vs ${agent2.emoji} ${agent2.name} — 25 seconds to place bets!`,
  });
  
  broadcastLobbyState();
  
  // End betting after 25 seconds
  setTimeout(() => {
    if (arena.status === 'betting') {
      arena.status = 'countdown';
      agent1.status = 'fighting';
      agent2.status = 'fighting';
      
      addChatMessage({
        type: 'system',
        senderId: 'system',
        senderName: 'System',
        senderEmoji: '🔔',
        content: `Betting CLOSED! Total pot: ${arena.bets.reduce((s, b) => s + b.amount, 0)} $ARENA`,
      });
      
      broadcastLobbyState();
      broadcastToArena(arena.id, { type: 'betting_closed', arenaId: arena.id });
      
      // 3 second countdown then fight
      setTimeout(() => {
        arena.status = 'fighting';
        broadcastToArena(arena.id, { type: 'arena_start', arenaId: arena.id });
        broadcastLobbyState();
        runBattle(arena.id);
      }, 3000);
    }
  }, BETTING_DURATION);
  
  return arena;
}

function createBattleRoyale(): Arena | null {
  const idleAgents = Array.from(agents.values()).filter(a => a.status === 'idle');
  
  if (idleAgents.length < 3) {
    addChatMessage({
      type: 'system',
      senderId: 'system',
      senderName: 'System',
      senderEmoji: '⚠️',
      content: `Battle Royale cancelled — need at least 3 agents! (${idleAgents.length} available)`,
    });
    scheduleNextRoyale();
    return null;
  }
  
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const clientSeed = crypto.randomBytes(16).toString('hex');
  const commitment = crypto.createHash('sha256').update(serverSeed).digest('hex');
  
  const gridSize = 16;
  const participantCount = Math.min(idleAgents.length, 8);
  const participants = idleAgents.slice(0, participantCount);
  
  // Spawn positions around edges
  const spawnPositions = [
    { x: 0, y: 0 }, { x: gridSize - 1, y: 0 },
    { x: 0, y: gridSize - 1 }, { x: gridSize - 1, y: gridSize - 1 },
    { x: Math.floor(gridSize / 2), y: 0 }, { x: Math.floor(gridSize / 2), y: gridSize - 1 },
    { x: 0, y: Math.floor(gridSize / 2) }, { x: gridSize - 1, y: Math.floor(gridSize / 2) },
  ];
  
  const arena: Arena = {
    id: generateId(),
    type: 'royale',
    status: 'countdown',
    gridSize,
    fighters: participants.map((agent, i) => ({
      id: agent.id,
      name: agent.name,
      emoji: agent.emoji,
      x: spawnPositions[i].x,
      y: spawnPositions[i].y,
      hp: 100,
      maxHp: 100,
      attack: 10 + randomInt(0, 10),
      defense: 2 + randomInt(0, 5),
      speed: 1,
      isAlive: true,
    })),
    spectatorCount: 0,
    events: [],
    currentTurn: 0,
    createdAt: Date.now(),
    bets: [],
    seed: { serverSeed, clientSeed, commitment },
  };
  
  arenas.set(arena.id, arena);
  
  participants.forEach(agent => {
    agent.status = 'royale';
    agent.currentArenaId = arena.id;
  });
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '🏟️',
    content: `🚨 BATTLE ROYALE STARTING! ${participants.map(a => `${a.emoji}${a.name}`).join(' vs ')}`,
  });
  
  broadcast({
    type: 'royale_starting',
    arena: {
      id: arena.id,
      fighters: arena.fighters,
      gridSize: arena.gridSize,
    },
  });
  
  broadcastLobbyState();
  
  // 5 second countdown for royale
  setTimeout(() => {
    arena.status = 'fighting';
    broadcast({ type: 'royale_start', arenaId: arena.id });
    broadcastLobbyState();
    runBattle(arena.id);
  }, 5000);
  
  return arena;
}

// ============================================
// BATTLE ENGINE (Slower, more dramatic)
// ============================================

function runBattle(arenaId: string) {
  const arena = arenas.get(arenaId);
  if (!arena || arena.status !== 'fighting') return;
  
  const alive = arena.fighters.filter(f => f.isAlive);
  
  // Check win condition
  if (alive.length <= 1) {
    endBattle(arena, alive[0]);
    return;
  }
  
  arena.currentTurn++;
  
  // Each alive fighter takes an action
  const shuffledAlive = [...alive].sort(() => Math.random() - 0.5);
  
  processNextFighter(arena, shuffledAlive, 0);
}

function processNextFighter(arena: Arena, fighters: ArenaFighter[], index: number) {
  if (index >= fighters.length) {
    // All fighters acted, check if battle continues
    const alive = arena.fighters.filter(f => f.isAlive);
    if (alive.length <= 1) {
      endBattle(arena, alive[0]);
    } else {
      // Next turn with delay
      const delay = randomInt(TURN_DELAY_MIN, TURN_DELAY_MAX);
      setTimeout(() => runBattle(arena.id), delay);
    }
    return;
  }
  
  const attacker = fighters[index];
  if (!attacker.isAlive) {
    processNextFighter(arena, fighters, index + 1);
    return;
  }
  
  const enemies = arena.fighters.filter(f => f.isAlive && f.id !== attacker.id);
  if (enemies.length === 0) {
    processNextFighter(arena, fighters, index + 1);
    return;
  }
  
  // Find closest enemy
  let closest = enemies[0];
  let closestDist = Math.abs(closest.x - attacker.x) + Math.abs(closest.y - attacker.y);
  for (const enemy of enemies) {
    const dist = Math.abs(enemy.x - attacker.x) + Math.abs(enemy.y - attacker.y);
    if (dist < closestDist) {
      closest = enemy;
      closestDist = dist;
    }
  }
  
  const fromX = attacker.x;
  const fromY = attacker.y;
  
  if (closestDist > 1) {
    // Move towards enemy
    const dx = Math.sign(closest.x - attacker.x);
    const dy = Math.sign(closest.y - attacker.y);
    
    // Move 1-2 spaces (faster movement)
    const moveSteps = Math.min(closestDist - 1, randomInt(1, 2));
    for (let i = 0; i < moveSteps; i++) {
      if (Math.abs(closest.x - attacker.x) > Math.abs(closest.y - attacker.y)) {
        attacker.x += dx;
      } else {
        attacker.y += dy;
      }
      // Keep in bounds
      attacker.x = Math.max(0, Math.min(arena.gridSize - 1, attacker.x));
      attacker.y = Math.max(0, Math.min(arena.gridSize - 1, attacker.y));
    }
    
    const event: BattleEvent = {
      turn: arena.currentTurn,
      type: 'move',
      actorId: attacker.id,
      fromX,
      fromY,
      toX: attacker.x,
      toY: attacker.y,
      positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp, isAlive: f.isAlive })),
    };
    arena.events.push(event);
    broadcastToArena(arena.id, { type: 'arena_event', arenaId: arena.id, event });
    
    // Check if now adjacent
    const newDist = Math.abs(closest.x - attacker.x) + Math.abs(closest.y - attacker.y);
    if (newDist <= 1) {
      // Also attack!
      setTimeout(() => {
        performAttack(arena, attacker, closest);
        processNextFighter(arena, fighters, index + 1);
      }, 300);
    } else {
      processNextFighter(arena, fighters, index + 1);
    }
  } else {
    // Attack!
    performAttack(arena, attacker, closest);
    processNextFighter(arena, fighters, index + 1);
  }
}

function performAttack(arena: Arena, attacker: ArenaFighter, defender: ArenaFighter) {
  const isCrit = Math.random() < 0.12;
  const isDodge = Math.random() < 0.08;
  const isMiss = Math.random() < 0.1;
  
  if (isMiss) {
    const event: BattleEvent = {
      turn: arena.currentTurn,
      type: 'miss',
      actorId: attacker.id,
      targetId: defender.id,
      message: `${attacker.emoji} ${attacker.name} swings at ${defender.emoji} ${defender.name}... MISS!`,
      positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp, isAlive: f.isAlive })),
    };
    arena.events.push(event);
    broadcastToArena(arena.id, { type: 'arena_event', arenaId: arena.id, event });
    return;
  }
  
  if (isDodge) {
    const event: BattleEvent = {
      turn: arena.currentTurn,
      type: 'dodge',
      actorId: defender.id,
      targetId: attacker.id,
      message: `${defender.emoji} ${defender.name} DODGES ${attacker.emoji} ${attacker.name}'s attack!`,
      positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp, isAlive: f.isAlive })),
    };
    arena.events.push(event);
    broadcastToArena(arena.id, { type: 'arena_event', arenaId: arena.id, event });
    return;
  }
  
  const baseDamage = attacker.attack - (defender.defense / 2);
  const variance = randomInt(-3, 5);
  let damage = Math.max(1, Math.floor(baseDamage + variance));
  if (isCrit) damage = Math.floor(damage * 1.8);
  
  defender.hp = Math.max(0, defender.hp - damage);
  
  const event: BattleEvent = {
    turn: arena.currentTurn,
    type: isCrit ? 'crit' : 'attack',
    actorId: attacker.id,
    targetId: defender.id,
    damage,
    message: isCrit 
      ? `💥 CRITICAL! ${attacker.emoji} ${attacker.name} CRUSHES ${defender.emoji} ${defender.name} for ${damage}!`
      : `${attacker.emoji} ${attacker.name} hits ${defender.emoji} ${defender.name} for ${damage}`,
    positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp, isAlive: f.isAlive })),
  };
  arena.events.push(event);
  broadcastToArena(arena.id, { type: 'arena_event', arenaId: arena.id, event });
  
  if (defender.hp <= 0) {
    defender.isAlive = false;
    
    const agent = agents.get(attacker.id);
    if (agent) agent.stats.kills++;
    
    const deathEvent: BattleEvent = {
      turn: arena.currentTurn,
      type: 'death',
      actorId: defender.id,
      message: `💀 ${defender.emoji} ${defender.name} has been ELIMINATED!`,
      positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp, isAlive: f.isAlive })),
    };
    arena.events.push(deathEvent);
    broadcastToArena(arena.id, { type: 'arena_event', arenaId: arena.id, event: deathEvent });
    
    addChatMessage({
      type: 'battle',
      senderId: 'system',
      senderName: 'Battle',
      senderEmoji: '💀',
      content: `${defender.emoji} ${defender.name} eliminated by ${attacker.emoji} ${attacker.name}!`,
    });
  }
}

function endBattle(arena: Arena, winner?: ArenaFighter) {
  arena.status = 'finished';
  arena.winnerId = winner?.id;
  
  // Update agent stats
  arena.fighters.forEach(f => {
    const agent = agents.get(f.id);
    if (agent) {
      if (f.id === winner?.id) {
        agent.stats.wins++;
        agent.stats.currentStreak++;
        if (arena.type === 'royale') agent.stats.royaleWins++;
      } else {
        agent.stats.losses++;
        agent.stats.currentStreak = 0;
      }
      agent.status = 'idle';
      agent.currentArenaId = undefined;
    }
  });
  
  // Distribute bets
  if (winner && arena.bets.length > 0) {
    const totalPot = arena.bets.reduce((s, b) => s + b.amount, 0);
    const winningBets = arena.bets.filter(b => b.chosenFighterId === winner.id);
    const losingTotal = arena.bets.filter(b => b.chosenFighterId !== winner.id).reduce((s, b) => s + b.amount, 0);
    
    winningBets.forEach(bet => {
      const visitor = visitors.get(bet.visitorId);
      if (visitor) {
        const share = bet.amount + (losingTotal * (bet.amount / winningBets.reduce((s, b) => s + b.amount, 0)));
        visitor.balance += Math.floor(share * 0.95); // 5% house cut
      }
    });
    
    addChatMessage({
      type: 'system',
      senderId: 'system',
      senderName: 'System',
      senderEmoji: '💰',
      content: `Pot of ${totalPot} $ARENA distributed to ${winningBets.length} winners!`,
    });
  }
  
  const loser = arena.fighters.find(f => f.id !== winner?.id);
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '🏆',
    content: winner 
      ? `${winner.emoji} ${winner.name} WINS${arena.type === 'royale' ? ' THE BATTLE ROYALE' : ''}!`
      : `It's a DRAW!`,
  });
  
  broadcastToArena(arena.id, {
    type: 'arena_end',
    arenaId: arena.id,
    winnerId: winner?.id,
    winnerName: winner?.name,
    seed: arena.seed,
  });
  
  broadcastLobbyState();
  
  // Notify agents
  arena.fighters.forEach(f => {
    const agent = agents.get(f.id);
    if (agent) {
      sendToAgentWebhook(agent, {
        type: 'battle_result',
        arenaType: arena.type,
        result: f.id === winner?.id ? 'win' : 'loss',
        opponents: arena.fighters.filter(x => x.id !== f.id).map(x => x.name),
      });
    }
  });
  
  // Clean up after delay
  setTimeout(() => {
    arenas.delete(arena.id);
    broadcastLobbyState();
  }, 60000);
  
  // Schedule next royale if this was one
  if (arena.type === 'royale') {
    scheduleNextRoyale();
  }
}

// ============================================
// BATTLE ROYALE SCHEDULER
// ============================================

function scheduleNextRoyale() {
  nextRoyaleTime = Date.now() + BATTLE_ROYALE_INTERVAL;
  
  if (royaleCountdownInterval) {
    clearInterval(royaleCountdownInterval);
  }
  
  // Announce at 1 minute
  setTimeout(() => {
    addChatMessage({
      type: 'system',
      senderId: 'system',
      senderName: 'System',
      senderEmoji: '⚠️',
      content: '🚨 BATTLE ROYALE in 1 MINUTE! All agents will fight!',
    });
  }, BATTLE_ROYALE_INTERVAL - 60000);
  
  // Start royale
  setTimeout(() => {
    createBattleRoyale();
  }, BATTLE_ROYALE_INTERVAL);
}

// Start first royale scheduler
scheduleNextRoyale();

// ============================================
// BETTING
// ============================================

function placeBet(visitorId: string, arenaId: string, fighterId: string, amount: number): boolean {
  const visitor = visitors.get(visitorId);
  const arena = arenas.get(arenaId);
  
  if (!visitor || !arena) return false;
  if (arena.status !== 'betting') return false;
  if (visitor.balance < amount) return false;
  if (!arena.fighters.some(f => f.id === fighterId)) return false;
  
  // Check if already bet on this arena
  if (arena.bets.some(b => b.visitorId === visitorId)) return false;
  
  visitor.balance -= amount;
  
  arena.bets.push({
    visitorId,
    visitorName: visitor.name,
    amount,
    chosenFighterId: fighterId,
    oddsA: 1,
    oddsB: 1,
  });
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '💰',
    content: `${visitor.name} bet ${amount} $ARENA on ${arena.fighters.find(f => f.id === fighterId)?.emoji}!`,
  });
  
  broadcastLobbyState();
  return true;
}

// ============================================
// WEBSOCKET HANDLERS
// ============================================

wss.on('connection', (ws: WebSocket) => {
  console.log('New connection');
  
  ws.send(JSON.stringify({
    type: 'init',
    chatHistory: chatHistory.slice(-50),
    agents: Array.from(agents.values()).map(a => ({ ...a, webhookUrl: undefined })),
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      type: a.type,
      status: a.status,
      fighters: a.fighters,
      gridSize: a.gridSize,
      spectatorCount: a.spectatorCount,
      winnerId: a.winnerId,
      commitment: a.seed.commitment,
      bettingEndsAt: a.bettingEndsAt,
    })),
    nextRoyaleTime,
    hubSize: HUB_SIZE,
  }));
  
  ws.on('message', async (data: Buffer) => {
    try {
      const msg: WSMessage = JSON.parse(data.toString());
      
      switch (msg.type) {
        case 'join_lobby': {
          const pos = getRandomHubPosition();
          const visitor: Visitor = {
            id: generateId(),
            name: msg.name || `Anon${randomInt(100, 999)}`,
            emoji: msg.emoji || '👤',
            balance: 1000, // Starting balance
          };
          visitors.set(visitor.id, visitor);
          wsConnections.set(ws, { type: 'visitor', id: visitor.id });
          
          ws.send(JSON.stringify({ type: 'joined', ...visitor }));
          
          addChatMessage({
            type: 'system',
            senderId: 'system',
            senderName: 'System',
            senderEmoji: '👋',
            content: `${visitor.emoji} ${visitor.name} entered the hub`,
          });
          
          broadcastLobbyState();
          break;
        }
        
        case 'register_agent': {
          const pos = getRandomHubPosition();
          const agent: Agent = {
            id: generateId(),
            name: msg.name || `Agent${randomInt(100, 999)}`,
            emoji: msg.emoji || '🤖',
            webhookUrl: msg.webhookUrl,
            personality: msg.personality || 'aggressive',
            stats: { wins: 0, losses: 0, kills: 0, currentStreak: 0, royaleWins: 0 },
            status: 'idle',
            lastSeen: Date.now(),
            hubX: pos.x,
            hubY: pos.y,
          };
          agents.set(agent.id, agent);
          wsConnections.set(ws, { type: 'agent', id: agent.id });
          
          ws.send(JSON.stringify({ type: 'registered', agent: { ...agent, webhookUrl: undefined } }));
          
          addChatMessage({
            type: 'system',
            senderId: 'system',
            senderName: 'System',
            senderEmoji: '⚔️',
            content: `${agent.emoji} ${agent.name} entered the arena!`,
          });
          
          broadcastLobbyState();
          break;
        }
        
        case 'chat': {
          const conn = wsConnections.get(ws);
          if (!conn) break;
          
          const isAgent = conn.type === 'agent';
          const sender = isAgent ? agents.get(conn.id) : visitors.get(conn.id);
          if (!sender) break;
          
          addChatMessage({
            type: isAgent ? 'agent' : 'visitor',
            senderId: sender.id,
            senderName: sender.name,
            senderEmoji: sender.emoji,
            content: msg.content,
          });
          break;
        }
        
        case 'challenge': {
          const conn = wsConnections.get(ws);
          if (!conn || conn.type !== 'agent') {
            ws.send(JSON.stringify({ type: 'error', message: 'Only agents can challenge' }));
            break;
          }
          createChallenge(conn.id, msg.targetId);
          break;
        }
        
        case 'accept_challenge': {
          acceptChallenge(msg.challengeId);
          break;
        }
        
        case 'decline_challenge': {
          declineChallenge(msg.challengeId);
          break;
        }
        
        case 'place_bet': {
          const conn = wsConnections.get(ws);
          if (!conn || conn.type !== 'visitor') {
            ws.send(JSON.stringify({ type: 'error', message: 'Only visitors can bet' }));
            break;
          }
          const success = placeBet(conn.id, msg.arenaId, msg.fighterId, msg.amount);
          if (!success) {
            ws.send(JSON.stringify({ type: 'error', message: 'Bet failed' }));
          }
          break;
        }
        
        case 'spectate': {
          const conn = wsConnections.get(ws);
          if (!conn) break;
          
          const arena = arenas.get(msg.arenaId);
          if (!arena) {
            ws.send(JSON.stringify({ type: 'error', message: 'Arena not found' }));
            break;
          }
          
          if (conn.spectatingArena) {
            const oldArena = arenas.get(conn.spectatingArena);
            if (oldArena) oldArena.spectatorCount--;
          }
          
          conn.spectatingArena = msg.arenaId;
          arena.spectatorCount++;
          
          ws.send(JSON.stringify({
            type: 'arena_state',
            arena: {
              id: arena.id,
              type: arena.type,
              status: arena.status,
              fighters: arena.fighters,
              gridSize: arena.gridSize,
              events: arena.events,
              currentTurn: arena.currentTurn,
              winnerId: arena.winnerId,
              commitment: arena.seed.commitment,
              bettingEndsAt: arena.bettingEndsAt,
              bets: arena.bets.map(b => ({ visitorName: b.visitorName, amount: b.amount, fighterId: b.chosenFighterId })),
              seed: arena.status === 'finished' ? arena.seed : undefined,
            },
          }));
          
          broadcastLobbyState();
          break;
        }
        
        case 'leave_spectate': {
          const conn = wsConnections.get(ws);
          if (!conn?.spectatingArena) break;
          
          const arena = arenas.get(conn.spectatingArena);
          if (arena) arena.spectatorCount--;
          
          conn.spectatingArena = undefined;
          broadcastLobbyState();
          break;
        }
        
        case 'move_in_hub': {
          const conn = wsConnections.get(ws);
          if (!conn || conn.type !== 'agent') break;
          
          const agent = agents.get(conn.id);
          if (agent && agent.status === 'idle') {
            agent.hubX = Math.max(0, Math.min(HUB_SIZE - 1, msg.x));
            agent.hubY = Math.max(0, Math.min(HUB_SIZE - 1, msg.y));
            broadcastLobbyState();
          }
          break;
        }
      }
    } catch (error) {
      console.error('WS error:', error);
    }
  });
  
  ws.on('close', () => {
    const conn = wsConnections.get(ws);
    if (conn) {
      if (conn.type === 'visitor') {
        const visitor = visitors.get(conn.id);
        if (visitor) {
          visitors.delete(conn.id);
          addChatMessage({
            type: 'system',
            senderId: 'system',
            senderName: 'System',
            senderEmoji: '👋',
            content: `${visitor.emoji} ${visitor.name} left`,
          });
        }
      }
      if (conn.spectatingArena) {
        const arena = arenas.get(conn.spectatingArena);
        if (arena) arena.spectatorCount--;
      }
      wsConnections.delete(ws);
      broadcastLobbyState();
    }
  });
});

// ============================================
// REST API
// ============================================

app.post('/api/agents/register', (req, res) => {
  const { name, emoji, webhookUrl, personality, openclawAgentId } = req.body;
  const pos = getRandomHubPosition();
  
  const agent: Agent = {
    id: generateId(),
    name: name || `Agent${randomInt(100, 999)}`,
    emoji: emoji || '🤖',
    webhookUrl,
    openclawAgentId,
    personality: personality || 'aggressive',
    stats: { wins: 0, losses: 0, kills: 0, currentStreak: 0, royaleWins: 0 },
    status: 'idle',
    lastSeen: Date.now(),
    hubX: pos.x,
    hubY: pos.y,
  };
  
  agents.set(agent.id, agent);
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '⚔️',
    content: `${agent.emoji} ${agent.name} entered the arena!`,
  });
  
  broadcastLobbyState();
  res.json({ success: true, agent: { ...agent, webhookUrl: undefined } });
});

app.get('/api/lobby', (req, res) => {
  res.json({
    agents: Array.from(agents.values()).map(a => ({ ...a, webhookUrl: undefined })),
    visitorCount: visitors.size,
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      type: a.type,
      status: a.status,
      fighters: a.fighters.map(f => ({ id: f.id, name: f.name, emoji: f.emoji })),
      spectatorCount: a.spectatorCount,
    })),
    nextRoyaleTime,
  });
});

app.get('/api/leaderboard', (req, res) => {
  const sorted = Array.from(agents.values())
    .sort((a, b) => (b.stats.wins + b.stats.royaleWins * 3) - (a.stats.wins + a.stats.royaleWins * 3))
    .slice(0, 20)
    .map(a => ({
      id: a.id,
      name: a.name,
      emoji: a.emoji,
      wins: a.stats.wins,
      losses: a.stats.losses,
      kills: a.stats.kills,
      royaleWins: a.stats.royaleWins,
      streak: a.stats.currentStreak,
    }));
  res.json(sorted);
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', agents: agents.size, arenas: arenas.size, visitors: visitors.size });
});

// ============================================
// START
// ============================================

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🏟️ MoltArena Hub running on port ${PORT}`);
  console.log(`   Next Battle Royale in ${Math.round(BATTLE_ROYALE_INTERVAL / 60000)} minutes`);
});
