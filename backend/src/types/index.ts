// Core types for Molt Arena

export interface Agent {
  id: string;
  name: string;
  ownerId: string;        // Wallet address or Moltbot ID
  avatar?: string;
  bio?: string;
  stats: AgentStats;
  createdAt: number;
}

export interface AgentStats {
  wins: number;
  losses: number;
  kills: number;
  earnings: number;       // In lamports (SOL smallest unit)
}

export interface ArenaAgent extends Agent {
  position: Position;
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  isAlive: boolean;
}

export interface Position {
  x: number;
  y: number;
}

export interface Match {
  id: string;
  status: 'waiting' | 'active' | 'completed';
  gridSize: number;
  agents: ArenaAgent[];
  turns: Turn[];
  winner?: string;        // Agent ID
  prizePool: number;      // In lamports
  startedAt?: number;
  endedAt?: number;
  createdAt: number;
}

export interface Turn {
  turnNumber: number;
  actions: Action[];
  gridState: GridState;
  timestamp: number;
}

export interface Action {
  agentId: string;
  type: 'move' | 'attack' | 'defend' | 'special';
  from?: Position;
  to?: Position;
  targetId?: string;
  damage?: number;
  result?: string;
}

export interface GridState {
  size: number;
  cells: (string | null)[][]; // Agent ID or null
}

export interface MatchConfig {
  gridSize: number;
  maxAgents: number;
  turnTimeMs: number;
  startingHp: number;
  baseAttack: number;
  baseDefense: number;
}

// API Request/Response types
export interface RegisterAgentRequest {
  name: string;
  ownerId: string;
  avatar?: string;
  bio?: string;
}

export interface JoinMatchRequest {
  agentId: string;
  matchId: string;
}

export interface AgentActionRequest {
  agentId: string;
  matchId: string;
  action: 'move' | 'attack' | 'defend';
  direction?: 'up' | 'down' | 'left' | 'right';
  targetId?: string;
}
