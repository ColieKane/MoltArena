import { v4 as uuidv4 } from 'uuid';
import type { 
  Match, 
  ArenaAgent, 
  Agent, 
  Turn, 
  Action, 
  GridState, 
  Position,
  MatchConfig 
} from '../types/index.js';

// Default match configuration
const DEFAULT_CONFIG: MatchConfig = {
  gridSize: 8,
  maxAgents: 8,
  turnTimeMs: 5000,
  startingHp: 100,
  baseAttack: 20,
  baseDefense: 5,
};

// In-memory storage (replace with DB later)
const matches: Map<string, Match> = new Map();
const agents: Map<string, Agent> = new Map();

// ============ AGENT MANAGEMENT ============

export function registerAgent(name: string, ownerId: string, avatar?: string, bio?: string): Agent {
  const agent: Agent = {
    id: uuidv4(),
    name,
    ownerId,
    avatar,
    bio,
    stats: { wins: 0, losses: 0, kills: 0, earnings: 0 },
    createdAt: Date.now(),
  };
  agents.set(agent.id, agent);
  return agent;
}

export function getAgent(id: string): Agent | undefined {
  return agents.get(id);
}

export function getAllAgents(): Agent[] {
  return Array.from(agents.values());
}

// ============ MATCH MANAGEMENT ============

export function createMatch(config: Partial<MatchConfig> = {}): Match {
  const matchConfig = { ...DEFAULT_CONFIG, ...config };
  
  const match: Match = {
    id: uuidv4(),
    status: 'waiting',
    gridSize: matchConfig.gridSize,
    agents: [],
    turns: [],
    prizePool: 0,
    createdAt: Date.now(),
  };
  
  matches.set(match.id, match);
  return match;
}

export function getMatch(id: string): Match | undefined {
  return matches.get(id);
}

export function getActiveMatches(): Match[] {
  return Array.from(matches.values()).filter(m => m.status !== 'completed');
}

export function getAllMatches(): Match[] {
  return Array.from(matches.values());
}

// ============ JOIN MATCH ============

export function joinMatch(matchId: string, agentId: string): { success: boolean; error?: string } {
  const match = matches.get(matchId);
  const agent = agents.get(agentId);
  
  if (!match) return { success: false, error: 'Match not found' };
  if (!agent) return { success: false, error: 'Agent not found' };
  if (match.status !== 'waiting') return { success: false, error: 'Match already started' };
  if (match.agents.length >= DEFAULT_CONFIG.maxAgents) return { success: false, error: 'Match is full' };
  if (match.agents.some(a => a.id === agentId)) return { success: false, error: 'Agent already in match' };
  
  // Convert to arena agent with random spawn position
  const position = getRandomSpawnPosition(match);
  const arenaAgent: ArenaAgent = {
    ...agent,
    position,
    hp: DEFAULT_CONFIG.startingHp,
    maxHp: DEFAULT_CONFIG.startingHp,
    attack: DEFAULT_CONFIG.baseAttack,
    defense: DEFAULT_CONFIG.baseDefense,
    isAlive: true,
  };
  
  match.agents.push(arenaAgent);
  return { success: true };
}

function getRandomSpawnPosition(match: Match): Position {
  const occupied = new Set(match.agents.map(a => `${a.position.x},${a.position.y}`));
  let position: Position;
  
  do {
    position = {
      x: Math.floor(Math.random() * match.gridSize),
      y: Math.floor(Math.random() * match.gridSize),
    };
  } while (occupied.has(`${position.x},${position.y}`));
  
  return position;
}

// ============ GAME LOGIC ============

export function startMatch(matchId: string): { success: boolean; error?: string } {
  const match = matches.get(matchId);
  
  if (!match) return { success: false, error: 'Match not found' };
  if (match.status !== 'waiting') return { success: false, error: 'Match already started' };
  if (match.agents.length < 2) return { success: false, error: 'Need at least 2 agents' };
  
  match.status = 'active';
  match.startedAt = Date.now();
  
  // Record initial state
  match.turns.push({
    turnNumber: 0,
    actions: [],
    gridState: getGridState(match),
    timestamp: Date.now(),
  });
  
  return { success: true };
}

export function submitAction(
  matchId: string, 
  agentId: string, 
  actionType: 'move' | 'attack' | 'defend',
  direction?: 'up' | 'down' | 'left' | 'right'
): { success: boolean; error?: string; action?: Action } {
  const match = matches.get(matchId);
  
  if (!match) return { success: false, error: 'Match not found' };
  if (match.status !== 'active') return { success: false, error: 'Match not active' };
  
  const agent = match.agents.find(a => a.id === agentId);
  if (!agent) return { success: false, error: 'Agent not in match' };
  if (!agent.isAlive) return { success: false, error: 'Agent is dead' };
  
  let action: Action;
  
  switch (actionType) {
    case 'move':
      action = handleMove(match, agent, direction!);
      break;
    case 'attack':
      action = handleAttack(match, agent, direction!);
      break;
    case 'defend':
      action = handleDefend(agent);
      break;
    default:
      return { success: false, error: 'Invalid action type' };
  }
  
  return { success: true, action };
}

function handleMove(match: Match, agent: ArenaAgent, direction: string): Action {
  const from = { ...agent.position };
  const to = getNewPosition(agent.position, direction, match.gridSize);
  
  // Check if position is occupied
  const occupied = match.agents.find(a => 
    a.isAlive && a.id !== agent.id && a.position.x === to.x && a.position.y === to.y
  );
  
  if (!occupied && (to.x !== from.x || to.y !== from.y)) {
    agent.position = to;
  }
  
  return {
    agentId: agent.id,
    type: 'move',
    from,
    to: agent.position,
    result: occupied ? 'blocked' : 'moved',
  };
}

function handleAttack(match: Match, agent: ArenaAgent, direction: string): Action {
  const targetPos = getNewPosition(agent.position, direction, match.gridSize);
  const target = match.agents.find(a => 
    a.isAlive && a.position.x === targetPos.x && a.position.y === targetPos.y
  );
  
  if (!target) {
    return {
      agentId: agent.id,
      type: 'attack',
      from: agent.position,
      to: targetPos,
      result: 'missed',
    };
  }
  
  // Calculate damage
  const damage = Math.max(1, agent.attack - target.defense + Math.floor(Math.random() * 10) - 5);
  target.hp -= damage;
  
  if (target.hp <= 0) {
    target.hp = 0;
    target.isAlive = false;
    
    // Update stats
    const attackerStats = agents.get(agent.id);
    const targetStats = agents.get(target.id);
    if (attackerStats) attackerStats.stats.kills++;
    if (targetStats) targetStats.stats.losses++;
  }
  
  return {
    agentId: agent.id,
    type: 'attack',
    from: agent.position,
    targetId: target.id,
    damage,
    result: target.isAlive ? 'hit' : 'killed',
  };
}

function handleDefend(agent: ArenaAgent): Action {
  // Defending increases defense temporarily (would need turn tracking)
  return {
    agentId: agent.id,
    type: 'defend',
    result: 'defending',
  };
}

function getNewPosition(pos: Position, direction: string, gridSize: number): Position {
  const newPos = { ...pos };
  
  switch (direction) {
    case 'up': newPos.y = Math.max(0, pos.y - 1); break;
    case 'down': newPos.y = Math.min(gridSize - 1, pos.y + 1); break;
    case 'left': newPos.x = Math.max(0, pos.x - 1); break;
    case 'right': newPos.x = Math.min(gridSize - 1, pos.x + 1); break;
  }
  
  return newPos;
}

// ============ TURN PROCESSING ============

export function processTurn(matchId: string, actions: Action[]): { success: boolean; turn?: Turn; winner?: string } {
  const match = matches.get(matchId);
  if (!match || match.status !== 'active') {
    return { success: false };
  }
  
  const turnNumber = match.turns.length;
  const turn: Turn = {
    turnNumber,
    actions,
    gridState: getGridState(match),
    timestamp: Date.now(),
  };
  
  match.turns.push(turn);
  
  // Check for winner
  const aliveAgents = match.agents.filter(a => a.isAlive);
  
  if (aliveAgents.length === 1) {
    match.status = 'completed';
    match.winner = aliveAgents[0].id;
    match.endedAt = Date.now();
    
    // Update winner stats
    const winnerStats = agents.get(match.winner);
    if (winnerStats) winnerStats.stats.wins++;
    
    return { success: true, turn, winner: match.winner };
  }
  
  if (aliveAgents.length === 0) {
    // Draw - everyone died
    match.status = 'completed';
    match.endedAt = Date.now();
    return { success: true, turn };
  }
  
  return { success: true, turn };
}

function getGridState(match: Match): GridState {
  const cells: (string | null)[][] = Array(match.gridSize)
    .fill(null)
    .map(() => Array(match.gridSize).fill(null));
  
  for (const agent of match.agents) {
    if (agent.isAlive) {
      cells[agent.position.y][agent.position.x] = agent.id;
    }
  }
  
  return { size: match.gridSize, cells };
}

// ============ AUTO BATTLE (for testing/spectating) ============

export function runAutoBattle(matchId: string): { success: boolean; error?: string } {
  const match = matches.get(matchId);
  
  if (!match) return { success: false, error: 'Match not found' };
  if (match.status === 'completed') return { success: false, error: 'Match already completed' };
  
  if (match.status === 'waiting') {
    const startResult = startMatch(matchId);
    if (!startResult.success) return startResult;
  }
  
  // Run until we have a winner (max 100 turns to prevent infinite)
  let turnCount = 0;
  const maxTurns = 100;
  
  while (match.status === 'active' && turnCount < maxTurns) {
    const actions: Action[] = [];
    
    for (const agent of match.agents) {
      if (!agent.isAlive) continue;
      
      // Simple AI: attack if adjacent enemy, else move toward nearest enemy
      const action = getAIAction(match, agent);
      if (action) {
        actions.push(action);
        
        // Apply action immediately for auto-battle
        if (action.type === 'attack' && action.targetId) {
          const target = match.agents.find(a => a.id === action.targetId);
          if (target && action.damage) {
            target.hp -= action.damage;
            if (target.hp <= 0) {
              target.hp = 0;
              target.isAlive = false;
            }
          }
        } else if (action.type === 'move' && action.to) {
          agent.position = action.to;
        }
      }
    }
    
    processTurn(matchId, actions);
    turnCount++;
  }
  
  return { success: true };
}

function getAIAction(match: Match, agent: ArenaAgent): Action | null {
  const enemies = match.agents.filter(a => a.isAlive && a.id !== agent.id);
  if (enemies.length === 0) return null;
  
  // Find adjacent enemy
  const directions = ['up', 'down', 'left', 'right'] as const;
  for (const dir of directions) {
    const targetPos = getNewPosition(agent.position, dir, match.gridSize);
    const adjacent = enemies.find(e => e.position.x === targetPos.x && e.position.y === targetPos.y);
    
    if (adjacent) {
      // Attack!
      const damage = Math.max(1, agent.attack - adjacent.defense + Math.floor(Math.random() * 10) - 5);
      return {
        agentId: agent.id,
        type: 'attack',
        from: agent.position,
        targetId: adjacent.id,
        damage,
        result: adjacent.hp - damage <= 0 ? 'killed' : 'hit',
      };
    }
  }
  
  // No adjacent enemy - move toward nearest
  const nearest = enemies.reduce((closest, enemy) => {
    const distToEnemy = Math.abs(enemy.position.x - agent.position.x) + Math.abs(enemy.position.y - agent.position.y);
    const distToClosest = Math.abs(closest.position.x - agent.position.x) + Math.abs(closest.position.y - agent.position.y);
    return distToEnemy < distToClosest ? enemy : closest;
  });
  
  // Determine direction to move
  let direction: 'up' | 'down' | 'left' | 'right';
  const dx = nearest.position.x - agent.position.x;
  const dy = nearest.position.y - agent.position.y;
  
  if (Math.abs(dx) > Math.abs(dy)) {
    direction = dx > 0 ? 'right' : 'left';
  } else {
    direction = dy > 0 ? 'down' : 'up';
  }
  
  const newPos = getNewPosition(agent.position, direction, match.gridSize);
  
  return {
    agentId: agent.id,
    type: 'move',
    from: { ...agent.position },
    to: newPos,
    result: 'moved',
  };
}
