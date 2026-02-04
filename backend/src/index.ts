import express, { Request, Response } from 'express';
import cors from 'cors';
import crypto from 'crypto';
import {
  initDefaultMoltbots,
  registerMoltbot,
  getMoltbot,
  listMoltbots,
  broadcastBattleEvent,
  generateBattleCommentary,
  announceToMainSession,
  type MoltbotAgent,
} from './moltbot';

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json());

// ============ PROVABLY FAIR RNG ============
// Server seed + client seed = deterministic, verifiable randomness
function createMatchRNG(serverSeed: string, clientSeed: string = 'arena') {
  let nonce = 0;
  
  return {
    serverSeed,
    clientSeed,
    // Get next random number (0-1)
    next(): number {
      const hash = crypto.createHash('sha256')
        .update(`${serverSeed}:${clientSeed}:${nonce++}`)
        .digest('hex');
      // Use first 8 hex chars (32 bits)
      return parseInt(hash.slice(0, 8), 16) / 0xffffffff;
    },
    // Random int between min and max (inclusive)
    nextInt(min: number, max: number): number {
      return Math.floor(this.next() * (max - min + 1)) + min;
    },
    // Shuffle array
    shuffle<T>(array: T[]): T[] {
      const result = [...array];
      for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(this.next() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    },
    getNonce(): number {
      return nonce;
    }
  };
}

// ============ TYPES ============
interface Agent {
  id: string;
  name: string;
  ownerId: string;
  moltbotId?: string;       // Links to a Moltbot personality
  openclawAgentId?: string; // Links to OpenClaw agent for notifications
  wins: number;
  losses: number;
  kills: number;
}

interface ArenaAgent extends Agent {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  isAlive: boolean;
  items: Item[];
}

interface Item {
  type: 'damage' | 'heal' | 'shield' | 'speed';
  name: string;
  value: number;
  emoji: string;
}

interface Chest {
  id: string;
  x: number;
  y: number;
  item: Item;
  opened: boolean;
}

interface Match {
  id: string;
  status: 'waiting' | 'active' | 'completed';
  gridSize: number;
  agents: ArenaAgent[];
  chests: Chest[];
  turns: Turn[];
  winner: string | null;
  serverSeed: string;
  serverSeedHash: string; // Revealed after match
  clientSeed: string;
  createdAt: number;
}

interface Turn {
  turn: number;
  actions: any[];
}

// ============ ITEMS ============
const ITEM_POOL: Item[] = [
  { type: 'damage', name: 'Sword', value: 10, emoji: '🗡️' },
  { type: 'damage', name: 'Axe', value: 15, emoji: '🪓' },
  { type: 'damage', name: 'Fire Scroll', value: 20, emoji: '🔥' },
  { type: 'heal', name: 'Potion', value: 30, emoji: '🧪' },
  { type: 'heal', name: 'Med Kit', value: 50, emoji: '💊' },
  { type: 'shield', name: 'Armor', value: 10, emoji: '🛡️' },
  { type: 'shield', name: 'Force Field', value: 20, emoji: '🔮' },
  { type: 'speed', name: 'Boots', value: 1, emoji: '👟' },
];

// ============ STORAGE ============
const agents = new Map<string, Agent>();
const matches = new Map<string, Match>();

// Helper to generate IDs
function generateId(): string {
  return crypto.randomBytes(16).toString('hex');
}

// ============ SPAWN POSITIONS ============
// Spawn agents in corners and edges for fair distribution
function getSpawnPositions(gridSize: number, count: number): {x: number, y: number}[] {
  const margin = 2;
  const positions = [
    // Corners
    { x: margin, y: margin },
    { x: gridSize - margin - 1, y: margin },
    { x: margin, y: gridSize - margin - 1 },
    { x: gridSize - margin - 1, y: gridSize - margin - 1 },
    // Mid edges
    { x: Math.floor(gridSize / 2), y: margin },
    { x: Math.floor(gridSize / 2), y: gridSize - margin - 1 },
    { x: margin, y: Math.floor(gridSize / 2) },
    { x: gridSize - margin - 1, y: Math.floor(gridSize / 2) },
  ];
  
  return positions.slice(0, count);
}

// ============ ROUTES ============

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', agents: agents.size, matches: matches.size });
});

// Register agent
app.post('/api/agents/register', (req: Request, res: Response) => {
  try {
    const { name, ownerId, moltbotId, openclawAgentId } = req.body;
    if (!name || !ownerId) {
      res.status(400).json({ error: 'name and ownerId required' });
      return;
    }
    const agent: Agent = {
      id: generateId(),
      name,
      ownerId,
      moltbotId,           // Optional: links to Moltbot personality
      openclawAgentId,     // Optional: links to OpenClaw agent
      wins: 0,
      losses: 0,
      kills: 0,
    };
    agents.set(agent.id, agent);
    res.json({ success: true, agent });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// List agents
app.get('/api/agents', (_req: Request, res: Response) => {
  res.json({ agents: Array.from(agents.values()) });
});

// Get agent
app.get('/api/agents/:id', (req: Request, res: Response) => {
  const agent = agents.get(req.params.id);
  if (!agent) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  res.json({ agent });
});

// Create match
app.post('/api/matches/create', (req: Request, res: Response) => {
  try {
    const gridSize = req.body.gridSize || 16;
    const serverSeed = crypto.randomBytes(32).toString('hex');
    const serverSeedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');
    
    const match: Match = {
      id: generateId(),
      status: 'waiting',
      gridSize,
      agents: [],
      chests: [],
      turns: [],
      winner: null,
      serverSeed, // Hidden until match ends
      serverSeedHash, // Shown before match starts (commitment)
      clientSeed: req.body.clientSeed || 'arena-' + Date.now(),
      createdAt: Date.now(),
    };
    matches.set(match.id, match);
    
    // Return match without revealing server seed
    res.json({ 
      success: true, 
      match: {
        ...match,
        serverSeed: undefined, // Don't reveal yet
      },
      commitment: serverSeedHash, // Players can verify this later
    });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// List matches
app.get('/api/matches', (_req: Request, res: Response) => {
  const matchList = Array.from(matches.values()).map(m => ({
    ...m,
    serverSeed: m.status === 'completed' ? m.serverSeed : undefined,
  }));
  res.json({ matches: matchList });
});

// Get match
app.get('/api/matches/:id', (req: Request, res: Response) => {
  const match = matches.get(req.params.id);
  if (!match) {
    res.status(404).json({ error: 'Match not found' });
    return;
  }
  res.json({ 
    match: {
      ...match,
      serverSeed: match.status === 'completed' ? match.serverSeed : undefined,
    }
  });
});

// Join match
app.post('/api/matches/:id/join', (req: Request, res: Response) => {
  try {
    const match = matches.get(req.params.id);
    const agent = agents.get(req.body.agentId);
    
    if (!match) { res.status(404).json({ error: 'Match not found' }); return; }
    if (!agent) { res.status(404).json({ error: 'Agent not found' }); return; }
    if (match.status !== 'waiting') { res.status(400).json({ error: 'Match already started' }); return; }
    if (match.agents.length >= 8) { res.status(400).json({ error: 'Match full' }); return; }
    if (match.agents.find(a => a.id === agent.id)) { res.status(400).json({ error: 'Agent already in match' }); return; }
    
    // Position will be assigned when battle starts
    const arenaAgent: ArenaAgent = {
      ...agent,
      x: 0,
      y: 0,
      hp: 100,
      maxHp: 100,
      attack: 15,
      defense: 5,
      speed: 1,
      isAlive: true,
      items: [],
    };
    
    match.agents.push(arenaAgent);
    res.json({ success: true, match: { ...match, serverSeed: undefined } });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// Run battle
app.post('/api/matches/:id/battle', (req: Request, res: Response) => {
  try {
    const match = matches.get(req.params.id);
    if (!match) { res.status(404).json({ error: 'Match not found' }); return; }
    if (match.agents.length < 2) { res.status(400).json({ error: 'Need 2+ agents' }); return; }
    
    // Initialize RNG
    const rng = createMatchRNG(match.serverSeed, match.clientSeed);
    
    // Assign spawn positions
    const spawns = getSpawnPositions(match.gridSize, match.agents.length);
    const shuffledSpawns = rng.shuffle(spawns);
    match.agents.forEach((agent, i) => {
      agent.x = shuffledSpawns[i].x;
      agent.y = shuffledSpawns[i].y;
    });
    
    // Spawn chests (5-10 chests based on agent count)
    const chestCount = Math.min(10, match.agents.length + rng.nextInt(3, 6));
    for (let i = 0; i < chestCount; i++) {
      let x: number = 0, y: number = 0;
      let attempts = 0;
      do {
        x = rng.nextInt(3, match.gridSize - 4);
        y = rng.nextInt(3, match.gridSize - 4);
        attempts++;
      } while (
        attempts < 50 && 
        (match.chests.some(c => c.x === x && c.y === y) ||
         match.agents.some(a => a.x === x && a.y === y))
      );
      
      const item = ITEM_POOL[rng.nextInt(0, ITEM_POOL.length - 1)];
      match.chests.push({
        id: generateId(),
        x, y,
        item: { ...item },
        opened: false,
      });
    }
    
    match.status = 'active';
    
    // Record initial state
    match.turns.push({
      turn: 0,
      actions: [{ event: 'start', agents: match.agents.map(a => ({ name: a.name, x: a.x, y: a.y })) }],
    });
    
    // Run battle simulation
    let turn = 0;
    const maxTurns = 100;
    
    while (turn < maxTurns) {
      const alive = match.agents.filter(a => a.isAlive);
      if (alive.length <= 1) break;
      
      turn++;
      const turnActions: any[] = [];
      
      // Sort by speed (faster agents act first)
      const actOrder = [...alive].sort((a, b) => (b.speed + rng.next() * 0.5) - (a.speed + rng.next() * 0.5));
      
      for (const agent of actOrder) {
        if (!agent.isAlive) continue;
        
        const enemies = alive.filter(e => e.id !== agent.id && e.isAlive);
        if (enemies.length === 0) break;
        
        // Check for chest at current position
        const chestHere = match.chests.find(c => !c.opened && c.x === agent.x && c.y === agent.y);
        if (chestHere) {
          chestHere.opened = true;
          agent.items.push(chestHere.item);
          
          // Apply item effect
          if (chestHere.item.type === 'damage') {
            agent.attack += chestHere.item.value;
          } else if (chestHere.item.type === 'heal') {
            agent.hp = Math.min(agent.maxHp, agent.hp + chestHere.item.value);
          } else if (chestHere.item.type === 'shield') {
            agent.defense += chestHere.item.value;
          } else if (chestHere.item.type === 'speed') {
            agent.speed += chestHere.item.value;
          }
          
          turnActions.push({
            event: 'loot',
            agent: agent.name,
            item: chestHere.item.name,
            emoji: chestHere.item.emoji,
            x: agent.x,
            y: agent.y,
          });
        }
        
        // Find nearest enemy
        let nearestEnemy = enemies[0];
        let nearestDist = Infinity;
        for (const enemy of enemies) {
          const dist = Math.abs(enemy.x - agent.x) + Math.abs(enemy.y - agent.y);
          if (dist < nearestDist) {
            nearestDist = dist;
            nearestEnemy = enemy;
          }
        }
        
        // Check for nearby chest if no enemy is adjacent
        const nearbyChest = match.chests.find(c => 
          !c.opened && 
          Math.abs(c.x - agent.x) + Math.abs(c.y - agent.y) <= 3 &&
          nearestDist > 2
        );
        
        if (nearestDist <= 1) {
          // Attack!
          const baseDamage = agent.attack + rng.nextInt(-5, 10);
          const damage = Math.max(1, baseDamage - nearestEnemy.defense);
          nearestEnemy.hp -= damage;
          
          turnActions.push({
            action: 'attack',
            agent: agent.name,
            target: nearestEnemy.name,
            damage,
            critical: baseDamage > agent.attack + 5,
            targetHp: Math.max(0, nearestEnemy.hp),
            x: agent.x,
            y: agent.y,
          });
          
          if (nearestEnemy.hp <= 0) {
            nearestEnemy.isAlive = false;
            nearestEnemy.hp = 0;
            agent.kills++;
            
            turnActions.push({
              event: 'kill',
              killer: agent.name,
              victim: nearestEnemy.name,
              x: nearestEnemy.x,
              y: nearestEnemy.y,
            });
          }
        } else {
          // Move toward target (enemy or chest)
          let targetX = nearestEnemy.x;
          let targetY = nearestEnemy.y;
          
          if (nearbyChest && rng.next() > 0.3) {
            targetX = nearbyChest.x;
            targetY = nearbyChest.y;
          }
          
          const oldX = agent.x;
          const oldY = agent.y;
          
          // Move based on speed (can move multiple tiles)
          for (let step = 0; step < agent.speed; step++) {
            const dx = targetX - agent.x;
            const dy = targetY - agent.y;
            
            if (dx === 0 && dy === 0) break;
            
            // Prefer larger distance axis
            if (Math.abs(dx) >= Math.abs(dy)) {
              agent.x += dx > 0 ? 1 : -1;
            } else {
              agent.y += dy > 0 ? 1 : -1;
            }
            
            // Keep in bounds
            agent.x = Math.max(0, Math.min(match.gridSize - 1, agent.x));
            agent.y = Math.max(0, Math.min(match.gridSize - 1, agent.y));
          }
          
          if (oldX !== agent.x || oldY !== agent.y) {
            turnActions.push({
              action: 'move',
              agent: agent.name,
              fromX: oldX,
              fromY: oldY,
              x: agent.x,
              y: agent.y,
            });
          }
        }
      }
      
      match.turns.push({ turn, actions: turnActions });
    }
    
    // Determine winner
    const survivors = match.agents.filter(a => a.isAlive);
    if (survivors.length === 1) {
      match.winner = survivors[0].id;
      const winnerAgent = agents.get(survivors[0].id);
      if (winnerAgent) winnerAgent.wins++;
      
      match.agents.filter(a => !a.isAlive).forEach(a => {
        const loser = agents.get(a.id);
        if (loser) loser.losses++;
      });
    }
    
    match.status = 'completed';
    
    // Broadcast battle end to all participants via OpenClaw webhooks
    const winnerName = survivors[0]?.name || 'No one';
    broadcastBattleEvent(
      {
        type: 'battle_end',
        matchId: match.id,
        data: {
          winner: winnerName,
          totalTurns: turn,
          serverSeed: match.serverSeed,
          serverSeedHash: match.serverSeedHash,
          clientSeed: match.clientSeed,
        },
      },
      match.agents.map(a => a.id)
    ).catch(err => console.error('[Battle] Broadcast failed:', err));
    
    res.json({ 
      success: true, 
      match,
      totalTurns: turn,
      verification: {
        serverSeed: match.serverSeed,
        serverSeedHash: match.serverSeedHash,
        clientSeed: match.clientSeed,
        message: 'Verify: SHA256(serverSeed) === serverSeedHash',
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: String(e) });
  }
});

// Get arena state
app.get('/api/arena/:matchId', (req: Request, res: Response) => {
  const match = matches.get(req.params.matchId);
  if (!match) { res.status(404).json({ error: 'Match not found' }); return; }
  
  res.json({
    matchId: match.id,
    status: match.status,
    gridSize: match.gridSize,
    agents: match.agents.map(a => ({
      id: a.id,
      name: a.name,
      x: a.x,
      y: a.y,
      hp: a.hp,
      maxHp: a.maxHp,
      attack: a.attack,
      defense: a.defense,
      speed: a.speed,
      isAlive: a.isAlive,
      items: a.items,
    })),
    chests: match.chests,
    turns: match.turns,
    winner: match.winner,
    verification: match.status === 'completed' ? {
      serverSeed: match.serverSeed,
      serverSeedHash: match.serverSeedHash,
      clientSeed: match.clientSeed,
    } : {
      serverSeedHash: match.serverSeedHash,
      clientSeed: match.clientSeed,
    }
  });
});

// ============ MOLTBOT ROUTES ============

// Register a new Moltbot agent
app.post('/api/moltbots/register', (req: Request, res: Response) => {
  try {
    const { name, openclawAgentId, webhookUrl, personality, battleCry, deathQuote, victoryQuote } = req.body;
    
    if (!name) {
      res.status(400).json({ error: 'name required' });
      return;
    }
    
    const moltbot = registerMoltbot({
      id: crypto.randomBytes(8).toString('hex'),
      name,
      openclawAgentId,
      webhookUrl,
      personality,
      battleCry,
      deathQuote,
      victoryQuote,
    });
    
    res.json({ success: true, moltbot });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// List all Moltbot agents
app.get('/api/moltbots', (_req: Request, res: Response) => {
  res.json({ moltbots: listMoltbots() });
});

// Get a specific Moltbot
app.get('/api/moltbots/:id', (req: Request, res: Response) => {
  const moltbot = getMoltbot(req.params.id);
  if (!moltbot) {
    res.status(404).json({ error: 'Moltbot not found' });
    return;
  }
  res.json({ moltbot });
});

// Get battle commentary for an agent
app.post('/api/moltbots/:id/commentary', async (req: Request, res: Response) => {
  try {
    const { event } = req.body;
    if (!event) {
      res.status(400).json({ error: 'event required' });
      return;
    }
    
    const commentary = await generateBattleCommentary(req.params.id, event);
    res.json({ commentary });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// Announce battle result to OpenClaw main session
app.post('/api/announce', async (req: Request, res: Response) => {
  try {
    const { text, mode } = req.body;
    if (!text) {
      res.status(400).json({ error: 'text required' });
      return;
    }
    
    const result = await announceToMainSession(text, { mode });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// ============ START ============
// Initialize default Moltbot agents
initDefaultMoltbots();

const server = app.listen(PORT, () => {
  console.log(`⚔️  Molt Arena API v2 running on http://localhost:${PORT}`);
  console.log(`📋 Features:`);
  console.log(`   - 16x16 grid`);
  console.log(`   - Corner spawns`);
  console.log(`   - Loot chests`);
  console.log(`   - Provably fair RNG`);
  console.log(`   - Up to 8 agents`);
  console.log(`   - 🤖 Moltbot integration (OpenClaw webhooks)`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use`);
  } else {
    console.error('❌ Server error:', err);
  }
  process.exit(1);
});

// Keep process alive
process.on('SIGINT', () => {
  console.log('\n👋 Shutting down...');
  server.close();
  process.exit(0);
});
