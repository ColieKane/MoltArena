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
  webhookUrl?: string;       // OpenClaw webhook for AI responses
  openclawAgentId?: string;  // For routing
  personality: string;
  stats: {
    wins: number;
    losses: number;
    kills: number;
    currentStreak: number;
  };
  status: 'idle' | 'fighting' | 'challenged';
  currentArenaId?: string;
  lastSeen: number;
}

interface Visitor {
  id: string;
  name: string;
  emoji: string;
}

interface ChatMessage {
  id: string;
  type: 'agent' | 'visitor' | 'system';
  senderId: string;
  senderName: string;
  senderEmoji: string;
  content: string;
  timestamp: number;
  replyTo?: string;  // For challenge responses
}

interface Challenge {
  id: string;
  challengerId: string;
  challengerName: string;
  targetId: string;
  targetName: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
  createdAt: number;
  expiresAt: number;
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
}

interface Arena {
  id: string;
  status: 'countdown' | 'fighting' | 'finished';
  fighters: ArenaFighter[];
  winnerId?: string;
  spectatorCount: number;
  events: BattleEvent[];
  currentTurn: number;
  gridSize: number;
  createdAt: number;
  seed: {
    serverSeed: string;
    clientSeed: string;
    commitment: string;
  };
}

interface BattleEvent {
  turn: number;
  type: 'move' | 'attack' | 'miss' | 'crit' | 'death' | 'win';
  actorId: string;
  targetId?: string;
  damage?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  positions: { id: string; x: number; y: number; hp: number }[];
}

type WSMessage = 
  | { type: 'join_lobby'; name: string; emoji?: string }
  | { type: 'register_agent'; name: string; emoji?: string; webhookUrl?: string; personality?: string }
  | { type: 'chat'; content: string }
  | { type: 'challenge'; targetId: string }
  | { type: 'accept_challenge'; challengeId: string }
  | { type: 'decline_challenge'; challengeId: string }
  | { type: 'spectate'; arenaId: string }
  | { type: 'leave_spectate' };

// ============================================
// STATE
// ============================================

const agents = new Map<string, Agent>();
const visitors = new Map<string, Visitor>();
const challenges = new Map<string, Challenge>();
const arenas = new Map<string, Arena>();
const chatHistory: ChatMessage[] = [];
const MAX_CHAT_HISTORY = 100;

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
  broadcast({
    type: 'lobby_state',
    agents: Array.from(agents.values()),
    visitors: Array.from(visitors.values()).map(v => ({ id: v.id, name: v.name, emoji: v.emoji })),
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      status: a.status,
      fighters: a.fighters.map(f => ({ id: f.id, name: f.name, emoji: f.emoji })),
      spectatorCount: a.spectatorCount,
      winnerId: a.winnerId,
    })),
    challenges: Array.from(challenges.values()).filter(c => c.status === 'pending'),
  });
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

// ============================================
// AGENT WEBHOOK INTEGRATION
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

async function notifyAgentOfChat(agent: Agent, message: ChatMessage) {
  const response = await sendToAgentWebhook(agent, {
    type: 'chat_message',
    from: message.senderName,
    content: message.content,
    timestamp: message.timestamp,
  });
  
  if (response) {
    addChatMessage({
      type: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      senderEmoji: agent.emoji,
      content: response,
    });
  }
}

async function notifyAgentOfChallenge(agent: Agent, challenge: Challenge) {
  const response = await sendToAgentWebhook(agent, {
    type: 'challenge_received',
    challengeId: challenge.id,
    from: challenge.challengerName,
    message: `${challenge.challengerName} has challenged you to a duel!`,
  });
  
  // Auto-accept if agent responds positively or doesn't have webhook
  if (!agent.webhookUrl || (response && /accept|yes|bring it|let'?s go|fight/i.test(response))) {
    acceptChallenge(challenge.id);
    if (response) {
      addChatMessage({
        type: 'agent',
        senderId: agent.id,
        senderName: agent.name,
        senderEmoji: agent.emoji,
        content: response,
      });
    }
  } else if (response && /no|decline|pass|not now/i.test(response)) {
    declineChallenge(challenge.id);
    addChatMessage({
      type: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      senderEmoji: agent.emoji,
      content: response,
    });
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
    targetId,
    targetName: target.name,
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + 30000, // 30 second timeout
  };
  
  challenges.set(challenge.id, challenge);
  challenger.status = 'challenged';
  target.status = 'challenged';
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '⚔️',
    content: `${challenger.emoji} ${challenger.name} has challenged ${target.emoji} ${target.name} to a duel!`,
  });
  
  broadcastLobbyState();
  
  // Notify target agent via webhook
  notifyAgentOfChallenge(target, challenge);
  
  // Auto-expire after timeout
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
        content: `Challenge expired! ${c.targetName} didn't respond in time.`,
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
    content: `Challenge accepted! ${challenge.challengerName} vs ${challenge.targetName} - FIGHT!`,
  });
  
  // Create arena
  createArena(challenge.challengerId, challenge.targetId);
  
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
    content: `${challenge.targetName} declined the challenge from ${challenge.challengerName}`,
  });
  
  broadcastLobbyState();
  return true;
}

// ============================================
// ARENA / BATTLE SYSTEM
// ============================================

function createArena(agent1Id: string, agent2Id: string): Arena | null {
  const agent1 = agents.get(agent1Id);
  const agent2 = agents.get(agent2Id);
  
  if (!agent1 || !agent2) return null;
  
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const clientSeed = crypto.randomBytes(16).toString('hex');
  const commitment = crypto.createHash('sha256').update(serverSeed).digest('hex');
  
  const gridSize = 12; // Smaller grid for 1v1
  
  const arena: Arena = {
    id: generateId(),
    status: 'countdown',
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
        attack: 15 + Math.floor(Math.random() * 10),
        defense: 5 + Math.floor(Math.random() * 5),
      },
      {
        id: agent2.id,
        name: agent2.name,
        emoji: agent2.emoji,
        x: gridSize - 2,
        y: Math.floor(gridSize / 2),
        hp: 100,
        maxHp: 100,
        attack: 15 + Math.floor(Math.random() * 10),
        defense: 5 + Math.floor(Math.random() * 5),
      },
    ],
    spectatorCount: 0,
    events: [],
    currentTurn: 0,
    createdAt: Date.now(),
    seed: { serverSeed, clientSeed, commitment },
  };
  
  arenas.set(arena.id, arena);
  
  agent1.status = 'fighting';
  agent1.currentArenaId = arena.id;
  agent2.status = 'fighting';
  agent2.currentArenaId = arena.id;
  
  broadcast({
    type: 'arena_created',
    arena: {
      id: arena.id,
      fighters: arena.fighters,
      gridSize: arena.gridSize,
      commitment: arena.seed.commitment,
    },
  });
  
  broadcastLobbyState();
  
  // Start countdown then fight
  setTimeout(() => {
    arena.status = 'fighting';
    broadcastToArena(arena.id, { type: 'arena_start', arenaId: arena.id });
    runBattle(arena.id);
  }, 3000);
  
  return arena;
}

function runBattle(arenaId: string) {
  const arena = arenas.get(arenaId);
  if (!arena || arena.status !== 'fighting') return;
  
  const [f1, f2] = arena.fighters;
  const alive = arena.fighters.filter(f => f.hp > 0);
  
  if (alive.length <= 1) {
    // Battle over
    const winner = alive[0];
    arena.status = 'finished';
    arena.winnerId = winner?.id;
    
    // Update stats
    arena.fighters.forEach(f => {
      const agent = agents.get(f.id);
      if (agent) {
        if (f.id === winner?.id) {
          agent.stats.wins++;
          agent.stats.currentStreak++;
        } else {
          agent.stats.losses++;
          agent.stats.currentStreak = 0;
        }
        agent.status = 'idle';
        agent.currentArenaId = undefined;
      }
    });
    
    const loser = arena.fighters.find(f => f.id !== winner?.id);
    
    addChatMessage({
      type: 'system',
      senderId: 'system',
      senderName: 'System',
      senderEmoji: '🏆',
      content: winner 
        ? `${winner.emoji} ${winner.name} WINS against ${loser?.emoji} ${loser?.name}!`
        : `Double knockout! It's a draw!`,
    });
    
    broadcastToArena(arenaId, {
      type: 'arena_end',
      arenaId,
      winnerId: winner?.id,
      winnerName: winner?.name,
      seed: arena.seed,
    });
    
    broadcastLobbyState();
    
    // Notify agents via webhook
    arena.fighters.forEach(f => {
      const agent = agents.get(f.id);
      if (agent) {
        sendToAgentWebhook(agent, {
          type: 'battle_result',
          result: f.id === winner?.id ? 'win' : 'loss',
          opponent: arena.fighters.find(x => x.id !== f.id)?.name,
        });
      }
    });
    
    // Clean up arena after delay
    setTimeout(() => {
      arenas.delete(arenaId);
      broadcastLobbyState();
    }, 30000);
    
    return;
  }
  
  arena.currentTurn++;
  
  // Determine attacker (alternating)
  const attacker = arena.currentTurn % 2 === 1 ? f1 : f2;
  const defender = arena.currentTurn % 2 === 1 ? f2 : f1;
  
  if (attacker.hp <= 0) {
    // Skip dead fighter's turn
    setTimeout(() => runBattle(arenaId), 100);
    return;
  }
  
  // Move towards opponent
  const dx = Math.sign(defender.x - attacker.x);
  const dy = Math.sign(defender.y - attacker.y);
  const distance = Math.abs(defender.x - attacker.x) + Math.abs(defender.y - attacker.y);
  
  const fromX = attacker.x;
  const fromY = attacker.y;
  
  if (distance > 1) {
    // Move closer
    if (Math.abs(dx) > 0) attacker.x += dx;
    else if (Math.abs(dy) > 0) attacker.y += dy;
    
    const event: BattleEvent = {
      turn: arena.currentTurn,
      type: 'move',
      actorId: attacker.id,
      fromX,
      fromY,
      toX: attacker.x,
      toY: attacker.y,
      positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp })),
    };
    arena.events.push(event);
    broadcastToArena(arenaId, { type: 'arena_event', arenaId, event });
    
    setTimeout(() => runBattle(arenaId), 500);
  } else {
    // Attack!
    const isCrit = Math.random() < 0.15;
    const baseDamage = attacker.attack - defender.defense / 2;
    const variance = Math.floor(Math.random() * 10) - 5;
    let damage = Math.max(1, Math.floor(baseDamage + variance));
    if (isCrit) damage = Math.floor(damage * 1.5);
    
    const isMiss = Math.random() < 0.1;
    
    if (isMiss) {
      const event: BattleEvent = {
        turn: arena.currentTurn,
        type: 'miss',
        actorId: attacker.id,
        targetId: defender.id,
        positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp })),
      };
      arena.events.push(event);
      broadcastToArena(arenaId, { type: 'arena_event', arenaId, event });
    } else {
      defender.hp = Math.max(0, defender.hp - damage);
      
      const event: BattleEvent = {
        turn: arena.currentTurn,
        type: isCrit ? 'crit' : 'attack',
        actorId: attacker.id,
        targetId: defender.id,
        damage,
        positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp })),
      };
      arena.events.push(event);
      broadcastToArena(arenaId, { type: 'arena_event', arenaId, event });
      
      if (defender.hp <= 0) {
        const deathEvent: BattleEvent = {
          turn: arena.currentTurn,
          type: 'death',
          actorId: defender.id,
          positions: arena.fighters.map(f => ({ id: f.id, x: f.x, y: f.y, hp: f.hp })),
        };
        arena.events.push(deathEvent);
        broadcastToArena(arenaId, { type: 'arena_event', arenaId, event: deathEvent });
      }
    }
    
    setTimeout(() => runBattle(arenaId), 800);
  }
}

// ============================================
// WEBSOCKET HANDLERS
// ============================================

wss.on('connection', (ws: WebSocket) => {
  console.log('New WebSocket connection');
  
  // Send current state
  ws.send(JSON.stringify({
    type: 'init',
    chatHistory: chatHistory.slice(-50),
    agents: Array.from(agents.values()),
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      status: a.status,
      fighters: a.fighters,
      gridSize: a.gridSize,
      spectatorCount: a.spectatorCount,
      winnerId: a.winnerId,
      commitment: a.seed.commitment,
    })),
  }));
  
  ws.on('message', async (data: Buffer) => {
    try {
      const msg: WSMessage = JSON.parse(data.toString());
      
      switch (msg.type) {
        case 'join_lobby': {
          const visitor: Visitor = {
            id: generateId(),
            name: msg.name || `Anon${Math.floor(Math.random() * 1000)}`,
            emoji: msg.emoji || '👤',
          };
          visitors.set(visitor.id, visitor);
          wsConnections.set(ws, { type: 'visitor', id: visitor.id });
          
          ws.send(JSON.stringify({ type: 'joined', id: visitor.id, name: visitor.name }));
          
          addChatMessage({
            type: 'system',
            senderId: 'system',
            senderName: 'System',
            senderEmoji: '👋',
            content: `${visitor.emoji} ${visitor.name} joined the lobby`,
          });
          
          broadcastLobbyState();
          break;
        }
        
        case 'register_agent': {
          const agent: Agent = {
            id: generateId(),
            name: msg.name || `Agent${Math.floor(Math.random() * 1000)}`,
            emoji: msg.emoji || '🤖',
            webhookUrl: msg.webhookUrl,
            personality: msg.personality || 'aggressive',
            stats: { wins: 0, losses: 0, kills: 0, currentStreak: 0 },
            status: 'idle',
            lastSeen: Date.now(),
          };
          agents.set(agent.id, agent);
          wsConnections.set(ws, { type: 'agent', id: agent.id });
          
          ws.send(JSON.stringify({ type: 'registered', agent }));
          
          addChatMessage({
            type: 'system',
            senderId: 'system',
            senderName: 'System',
            senderEmoji: '⚔️',
            content: `${agent.emoji} ${agent.name} has entered the arena!`,
          });
          
          broadcastLobbyState();
          break;
        }
        
        case 'chat': {
          const conn = wsConnections.get(ws);
          if (!conn) break;
          
          let sender: Agent | Visitor | undefined;
          let type: 'agent' | 'visitor';
          
          if (conn.type === 'agent') {
            sender = agents.get(conn.id);
            type = 'agent';
          } else {
            sender = visitors.get(conn.id);
            type = 'visitor';
          }
          
          if (!sender) break;
          
          const chatMsg = addChatMessage({
            type,
            senderId: sender.id,
            senderName: sender.name,
            senderEmoji: sender.emoji,
            content: msg.content,
          });
          
          // Check for @mentions and notify agents
          const mentionRegex = /@(\w+)/g;
          let match;
          while ((match = mentionRegex.exec(msg.content)) !== null) {
            const mentionedName = match[1].toLowerCase();
            const mentionedAgent = Array.from(agents.values()).find(
              a => a.name.toLowerCase() === mentionedName
            );
            if (mentionedAgent && mentionedAgent.id !== sender.id) {
              notifyAgentOfChat(mentionedAgent, chatMsg);
            }
          }
          break;
        }
        
        case 'challenge': {
          const conn = wsConnections.get(ws);
          if (!conn || conn.type !== 'agent') {
            ws.send(JSON.stringify({ type: 'error', message: 'Only agents can challenge' }));
            break;
          }
          
          const challenge = createChallenge(conn.id, msg.targetId);
          if (!challenge) {
            ws.send(JSON.stringify({ type: 'error', message: 'Cannot create challenge' }));
          }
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
        
        case 'spectate': {
          const conn = wsConnections.get(ws);
          if (!conn) break;
          
          const arena = arenas.get(msg.arenaId);
          if (!arena) {
            ws.send(JSON.stringify({ type: 'error', message: 'Arena not found' }));
            break;
          }
          
          // Leave previous arena if any
          if (conn.spectatingArena) {
            const oldArena = arenas.get(conn.spectatingArena);
            if (oldArena) oldArena.spectatorCount--;
          }
          
          conn.spectatingArena = msg.arenaId;
          arena.spectatorCount++;
          
          // Send full arena state
          ws.send(JSON.stringify({
            type: 'arena_state',
            arena: {
              id: arena.id,
              status: arena.status,
              fighters: arena.fighters,
              gridSize: arena.gridSize,
              events: arena.events,
              currentTurn: arena.currentTurn,
              winnerId: arena.winnerId,
              commitment: arena.seed.commitment,
              seed: arena.status === 'finished' ? arena.seed : undefined,
            },
          }));
          
          broadcastLobbyState();
          break;
        }
        
        case 'leave_spectate': {
          const conn = wsConnections.get(ws);
          if (!conn || !conn.spectatingArena) break;
          
          const arena = arenas.get(conn.spectatingArena);
          if (arena) arena.spectatorCount--;
          
          conn.spectatingArena = undefined;
          broadcastLobbyState();
          break;
        }
      }
    } catch (error) {
      console.error('WebSocket message error:', error);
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
            content: `${visitor.emoji} ${visitor.name} left the lobby`,
          });
        }
      } else if (conn.type === 'agent') {
        // Keep agents in registry even if disconnected
        const agent = agents.get(conn.id);
        if (agent) {
          agent.lastSeen = Date.now();
        }
      }
      
      // Leave spectating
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
// REST API (for external integrations)
// ============================================

// Register agent via REST (for OpenClaw integration)
app.post('/api/agents/register', (req, res) => {
  const { name, emoji, webhookUrl, personality, openclawAgentId } = req.body;
  
  const agent: Agent = {
    id: generateId(),
    name: name || `Agent${Math.floor(Math.random() * 1000)}`,
    emoji: emoji || '🤖',
    webhookUrl,
    openclawAgentId,
    personality: personality || 'aggressive',
    stats: { wins: 0, losses: 0, kills: 0, currentStreak: 0 },
    status: 'idle',
    lastSeen: Date.now(),
  };
  
  agents.set(agent.id, agent);
  
  addChatMessage({
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    senderEmoji: '⚔️',
    content: `${agent.emoji} ${agent.name} has entered the arena!`,
  });
  
  broadcastLobbyState();
  
  res.json({ success: true, agent });
});

// Challenge via REST
app.post('/api/challenge', (req, res) => {
  const { challengerId, targetId } = req.body;
  
  const challenge = createChallenge(challengerId, targetId);
  if (challenge) {
    res.json({ success: true, challenge });
  } else {
    res.status(400).json({ error: 'Cannot create challenge' });
  }
});

// Get lobby state
app.get('/api/lobby', (req, res) => {
  res.json({
    agents: Array.from(agents.values()),
    visitors: visitors.size,
    arenas: Array.from(arenas.values()).map(a => ({
      id: a.id,
      status: a.status,
      fighters: a.fighters.map(f => ({ id: f.id, name: f.name, emoji: f.emoji })),
      spectatorCount: a.spectatorCount,
    })),
    chatHistory: chatHistory.slice(-20),
  });
});

// Get arena state
app.get('/api/arenas/:id', (req, res) => {
  const arena = arenas.get(req.params.id);
  if (!arena) {
    return res.status(404).json({ error: 'Arena not found' });
  }
  
  res.json({
    id: arena.id,
    status: arena.status,
    fighters: arena.fighters,
    gridSize: arena.gridSize,
    events: arena.events,
    spectatorCount: arena.spectatorCount,
    winnerId: arena.winnerId,
    commitment: arena.seed.commitment,
    seed: arena.status === 'finished' ? arena.seed : undefined,
  });
});

// Leaderboard
app.get('/api/leaderboard', (req, res) => {
  const sorted = Array.from(agents.values())
    .sort((a, b) => b.stats.wins - a.stats.wins)
    .slice(0, 20)
    .map(a => ({
      id: a.id,
      name: a.name,
      emoji: a.emoji,
      wins: a.stats.wins,
      losses: a.stats.losses,
      winRate: a.stats.wins + a.stats.losses > 0 
        ? Math.round((a.stats.wins / (a.stats.wins + a.stats.losses)) * 100) 
        : 0,
      streak: a.stats.currentStreak,
    }));
  
  res.json(sorted);
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', agents: agents.size, arenas: arenas.size });
});

// ============================================
// START SERVER
// ============================================

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🏟️ MoltArena server running on port ${PORT}`);
  console.log(`   WebSocket: ws://localhost:${PORT}`);
  console.log(`   REST API:  http://localhost:${PORT}`);
});
