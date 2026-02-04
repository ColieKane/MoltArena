'use client';

import { useState, useEffect, useRef } from 'react';
import { WalletButton, useWallet } from '@/components/WalletProvider';

const API = 'http://localhost:3001';

const DEATH_MESSAGES = [
  'has been eliminated!',
  'got destroyed!',
  'is out!',
  'has fallen!',
  'was taken down!',
];

interface Item {
  type: string;
  name: string;
  value: number;
  emoji: string;
}

interface Agent {
  id: string;
  name: string;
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

interface Chest {
  id: string;
  x: number;
  y: number;
  item: Item;
  opened: boolean;
}

interface Turn {
  turn: number;
  actions: any[];
}

interface ArenaState {
  matchId: string;
  status: string;
  gridSize: number;
  agents: Agent[];
  chests: Chest[];
  turns: Turn[];
  winner: string | null;
  verification?: {
    serverSeed?: string;
    serverSeedHash: string;
    clientSeed: string;
  };
}

interface ReplayAgentState {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  alive: boolean;
  items: Item[];
}

interface FloatingText {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  type: 'damage' | 'heal' | 'loot' | 'kill' | 'critical';
}

// Agent colors
const AGENT_COLORS = [
  { bg: 'bg-red-500', border: 'border-red-400', glow: 'shadow-red-500/50' },
  { bg: 'bg-blue-500', border: 'border-blue-400', glow: 'shadow-blue-500/50' },
  { bg: 'bg-green-500', border: 'border-green-400', glow: 'shadow-green-500/50' },
  { bg: 'bg-yellow-500', border: 'border-yellow-400', glow: 'shadow-yellow-500/50' },
  { bg: 'bg-purple-500', border: 'border-purple-400', glow: 'shadow-purple-500/50' },
  { bg: 'bg-pink-500', border: 'border-pink-400', glow: 'shadow-pink-500/50' },
  { bg: 'bg-cyan-500', border: 'border-cyan-400', glow: 'shadow-cyan-500/50' },
  { bg: 'bg-orange-500', border: 'border-orange-400', glow: 'shadow-orange-500/50' },
];

// Calculate replay state for a given turn (pure function, no state updates)
function calculateReplayState(match: ArenaState, targetTurn: number): {
  agents: Map<string, ReplayAgentState>;
  chests: Map<string, boolean>;
  logs: string[];
} {
  const agentMap = new Map<string, ReplayAgentState>();
  const chestMap = new Map<string, boolean>();
  const logs: string[] = [];

  // Start with base stats
  match.agents.forEach(agent => {
    agentMap.set(agent.id, {
      x: 0, y: 0,
      hp: 100, maxHp: 100,
      attack: 15, defense: 5, speed: 1,
      alive: true, items: [],
    });
  });

  // Initialize chests
  match.chests?.forEach(chest => {
    chestMap.set(chest.id, false);
  });

  // Process turn 0 for initial positions
  if (match.turns[0]?.actions) {
    const startAction = match.turns[0].actions.find((a: any) => a.event === 'start');
    if (startAction?.agents) {
      startAction.agents.forEach((a: any) => {
        const agent = match.agents.find(ag => ag.name === a.name);
        if (agent) {
          const state = agentMap.get(agent.id);
          if (state) {
            state.x = a.x;
            state.y = a.y;
          }
        }
      });
    }
  }

  // Process turns 1 through targetTurn
  for (let t = 1; t <= targetTurn && t < match.turns.length; t++) {
    const turn = match.turns[t];
    if (!turn?.actions) continue;

    for (const action of turn.actions) {
      const agent = match.agents.find(a => a.name === action.agent);

      if (action.action === 'move' && agent) {
        const state = agentMap.get(agent.id);
        if (state) {
          state.x = action.x;
          state.y = action.y;
        }
      } else if (action.action === 'attack') {
        const target = match.agents.find(a => a.name === action.target);
        if (target) {
          const targetState = agentMap.get(target.id);
          if (targetState) {
            targetState.hp = Math.max(0, action.targetHp);
          }
        }
        // Only log for current turn
        if (t === targetTurn) {
          const emoji = action.critical ? '💥' : '⚔️';
          logs.push(`${emoji} ${action.agent} hits ${action.target} for ${action.damage}!`);
        }
      } else if (action.event === 'kill') {
        const victim = match.agents.find(a => a.name === action.victim);
        if (victim) {
          const victimState = agentMap.get(victim.id);
          if (victimState) {
            victimState.alive = false;
            victimState.hp = 0;
          }
        }
        if (t === targetTurn) {
          logs.push(`💀 ${action.victim} ${DEATH_MESSAGES[Math.floor(Math.random() * DEATH_MESSAGES.length)]}`);
        }
      } else if (action.event === 'loot' && agent) {
        const state = agentMap.get(agent.id);
        if (state) {
          const item: Item = { type: 'damage', name: action.item, value: 0, emoji: action.emoji };
          
          if (action.emoji === '🗡️' || action.emoji === '🪓' || action.emoji === '🔥') {
            state.attack += action.emoji === '🔥' ? 20 : action.emoji === '🪓' ? 15 : 10;
          } else if (action.emoji === '🧪' || action.emoji === '💊') {
            state.hp = Math.min(state.maxHp, state.hp + (action.emoji === '💊' ? 50 : 30));
          } else if (action.emoji === '🛡️' || action.emoji === '🔮') {
            state.defense += action.emoji === '🔮' ? 20 : 10;
          } else if (action.emoji === '👟') {
            state.speed += 1;
          }
          
          state.items.push(item);
          
          const chest = match.chests?.find(c => c.x === action.x && c.y === action.y);
          if (chest) chestMap.set(chest.id, true);
        }
        if (t === targetTurn) {
          logs.push(`${action.emoji} ${action.agent} found ${action.item}!`);
        }
      }
    }
  }

  return { agents: agentMap, chests: chestMap, logs };
}

export default function Home() {
  const [agents, setAgents] = useState<any[]>([]);
  const [matches, setMatches] = useState<any[]>([]);
  const [moltbots, setMoltbots] = useState<any[]>([]);
  const [selectedMatch, setSelectedMatch] = useState<ArenaState | null>(null);
  const [currentTurn, setCurrentTurn] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(600);
  const [newAgentName, setNewAgentName] = useState('');
  const [selectedMoltbot, setSelectedMoltbot] = useState('');
  const [battleLog, setBattleLog] = useState<string[]>([]);
  
  // Replay state
  const [replayAgents, setReplayAgents] = useState<Map<string, ReplayAgentState>>(new Map());
  const [replayChests, setReplayChests] = useState<Map<string, boolean>>(new Map());
  
  // Visual effects
  const [floatingTexts, setFloatingTexts] = useState<FloatingText[]>([]);
  const [explosions, setExplosions] = useState<{x: number, y: number, id: string}[]>([]);
  
  const floatIdRef = useRef(0);
  const lastProcessedTurn = useRef(-1);

  // Fetch functions
  const fetchAgents = async () => {
    try {
      const res = await fetch(`${API}/api/agents`);
      const data = await res.json();
      setAgents(data.agents || []);
    } catch (e) {
      console.error('Failed to fetch agents:', e);
    }
  };

  const fetchMatches = async () => {
    try {
      const res = await fetch(`${API}/api/matches`);
      const data = await res.json();
      setMatches(data.matches || []);
    } catch (e) {
      console.error('Failed to fetch matches:', e);
    }
  };

  const fetchMoltbots = async () => {
    try {
      const res = await fetch(`${API}/api/moltbots`);
      const data = await res.json();
      setMoltbots(data.moltbots || []);
    } catch (e) {
      console.error('Failed to fetch moltbots:', e);
    }
  };

  const fetchArena = async (matchId: string) => {
    try {
      const res = await fetch(`${API}/api/arena/${matchId}`);
      const data: ArenaState = await res.json();
      setSelectedMatch(data);
      setCurrentTurn(0);
      setBattleLog([]);
      setFloatingTexts([]);
      setExplosions([]);
      lastProcessedTurn.current = -1;
      
      // Calculate initial state
      const { agents: agentMap, chests: chestMap } = calculateReplayState(data, 0);
      setReplayAgents(agentMap);
      setReplayChests(chestMap);
    } catch (e) {
      console.error('Failed to fetch arena:', e);
    }
  };

  useEffect(() => {
    fetchAgents();
    fetchMatches();
    fetchMoltbots();
  }, []);

  // Update replay state when turn changes
  useEffect(() => {
    if (!selectedMatch) return;
    if (lastProcessedTurn.current === currentTurn) return;
    
    const { agents: agentMap, chests: chestMap, logs } = calculateReplayState(selectedMatch, currentTurn);
    setReplayAgents(agentMap);
    setReplayChests(chestMap);
    
    // Add logs for this turn
    if (logs.length > 0 && currentTurn > 0) {
      setBattleLog(prev => [...logs, ...prev].slice(0, 15));
      
      // Add visual effects for current turn actions
      const turn = selectedMatch.turns[currentTurn];
      if (turn?.actions) {
        for (const action of turn.actions) {
          if (action.event === 'kill') {
            const id = `exp-${floatIdRef.current++}`;
            setExplosions(prev => [...prev, { x: action.x, y: action.y, id }]);
            setTimeout(() => setExplosions(prev => prev.filter(e => e.id !== id)), 600);
          }
          
          if (action.action === 'attack') {
            const target = selectedMatch.agents.find(a => a.name === action.target);
            if (target) {
              const targetState = agentMap.get(target.id);
              if (targetState) {
                const id = `float-${floatIdRef.current++}`;
                const text = action.critical ? `CRIT! -${action.damage}` : `-${action.damage}`;
                const color = action.critical ? 'text-orange-400' : 'text-red-400';
                setFloatingTexts(prev => [...prev, { id, x: targetState.x, y: targetState.y, text, color, type: action.critical ? 'critical' : 'damage' }]);
                setTimeout(() => setFloatingTexts(prev => prev.filter(f => f.id !== id)), 1000);
              }
            }
          }
          
          if (action.event === 'loot') {
            const agent = selectedMatch.agents.find(a => a.name === action.agent);
            if (agent) {
              const state = agentMap.get(agent.id);
              if (state) {
                const id = `float-${floatIdRef.current++}`;
                setFloatingTexts(prev => [...prev, { id, x: state.x, y: state.y, text: `${action.emoji}`, color: 'text-yellow-400', type: 'loot' }]);
                setTimeout(() => setFloatingTexts(prev => prev.filter(f => f.id !== id)), 1000);
              }
            }
          }
        }
      }
    }
    
    lastProcessedTurn.current = currentTurn;
  }, [currentTurn, selectedMatch]);

  // Auto-play
  useEffect(() => {
    if (!isPlaying || !selectedMatch) return;
    if (currentTurn >= selectedMatch.turns.length - 1) {
      setIsPlaying(false);
      return;
    }
    
    const timer = setTimeout(() => setCurrentTurn(t => t + 1), playSpeed);
    return () => clearTimeout(timer);
  }, [isPlaying, currentTurn, selectedMatch, playSpeed]);

  // Actions
  const createAgent = async () => {
    if (!newAgentName.trim()) return;
    await fetch(`${API}/api/agents/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        name: newAgentName.trim(), 
        ownerId: 'user',
        moltbotId: selectedMoltbot || undefined,
      }),
    });
    setNewAgentName('');
    setSelectedMoltbot('');
    fetchAgents();
  };

  const quickBattle = async (count: number) => {
    if (agents.length < count) {
      alert(`Need at least ${count} agents!`);
      return;
    }
    
    const createRes = await fetch(`${API}/api/matches/create`, { 
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gridSize: 16 }),
    });
    const { match } = await createRes.json();
    
    const shuffled = [...agents].sort(() => Math.random() - 0.5);
    for (let i = 0; i < Math.min(count, shuffled.length); i++) {
      await fetch(`${API}/api/matches/${match.id}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: shuffled[i].id }),
      });
    }
    
    await fetch(`${API}/api/matches/${match.id}/battle`, { method: 'POST' });
    
    fetchMatches();
    fetchArena(match.id);
    setBattleLog([]);
    lastProcessedTurn.current = -1;
    
    setTimeout(() => setIsPlaying(true), 500);
  };

  const getAgentColor = (agentId: string) => {
    if (!selectedMatch) return AGENT_COLORS[0];
    const idx = selectedMatch.agents.findIndex(a => a.id === agentId);
    return AGENT_COLORS[idx % AGENT_COLORS.length];
  };

  // Render grid cell
  const renderCell = (x: number, y: number) => {
    if (!selectedMatch) {
      return <div key={`${x}-${y}`} className="aspect-square bg-gray-800/30 rounded-sm" />;
    }
    
    const agentEntry = [...replayAgents.entries()].find(([_, state]) => 
      state.x === x && state.y === y && state.alive
    );
    
    const chest = selectedMatch.chests?.find(c => {
      const opened = replayChests.get(c.id);
      return !opened && c.x === x && c.y === y;
    });
    
    const deadAgentEntry = [...replayAgents.entries()].find(([_, state]) => 
      state.x === x && state.y === y && !state.alive
    );
    
    const explosion = explosions.find(e => e.x === x && e.y === y);
    const floats = floatingTexts.filter(f => f.x === x && f.y === y);
    
    return (
      <div key={`${x}-${y}`} className="aspect-square relative">
        <div className={`w-full h-full rounded-sm transition-all duration-200 ${
          agentEntry ? '' : 'bg-gray-800/30 hover:bg-gray-700/30'
        }`}>
          
          {explosion && (
            <div className="absolute inset-0 flex items-center justify-center animate-ping">
              <div className="text-2xl">💥</div>
            </div>
          )}
          
          {agentEntry && (() => {
            const [agentId, state] = agentEntry;
            const agent = selectedMatch.agents.find(a => a.id === agentId);
            const color = getAgentColor(agentId);
            const hpPercent = (state.hp / state.maxHp) * 100;
            
            return (
              <div
                className={`w-full h-full ${color.bg} rounded-full flex items-center justify-center text-white text-xs font-bold shadow-lg ${color.glow} transition-all duration-300`}
                title={`${agent?.name} (${state.hp} HP)`}
              >
                {agent?.name.substring(0, 2).toUpperCase()}
                <div className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-4/5 h-1 bg-gray-900 rounded-full overflow-hidden">
                  <div 
                    className={`h-full transition-all duration-300 ${
                      hpPercent > 50 ? 'bg-green-400' : hpPercent > 25 ? 'bg-yellow-400' : 'bg-red-400'
                    }`}
                    style={{ width: `${hpPercent}%` }}
                  />
                </div>
              </div>
            );
          })()}
          
          {chest && !agentEntry && (
            <div className="w-full h-full bg-yellow-600/80 rounded-lg flex items-center justify-center animate-pulse">
              📦
            </div>
          )}
          
          {deadAgentEntry && !agentEntry && !explosion && (
            <div className="w-full h-full bg-gray-800/50 rounded-sm flex items-center justify-center opacity-40">
              💀
            </div>
          )}
        </div>
        
        {floats.map(f => (
          <div
            key={f.id}
            className={`absolute inset-0 flex items-center justify-center pointer-events-none z-10 ${f.color} font-bold text-xs`}
            style={{ animation: 'floatUp 1s ease-out forwards' }}
          >
            {f.text}
          </div>
        ))}
      </div>
    );
  };

  const gridSize = selectedMatch?.gridSize || 16;

  return (
    <main className="min-h-screen bg-gradient-to-br from-gray-900 via-slate-900 to-gray-900 text-white p-4">
      <style jsx global>{`
        @keyframes floatUp {
          0% { opacity: 1; transform: translateY(0); }
          100% { opacity: 0; transform: translateY(-20px); }
        }
      `}</style>

      {/* Header with Wallet */}
      <div className="max-w-7xl mx-auto flex justify-between items-center mb-6">
        <div>
          <h1 className="text-4xl md:text-5xl font-black bg-gradient-to-r from-red-500 via-orange-500 to-yellow-500 bg-clip-text text-transparent">
            ⚔️ MOLT ARENA
          </h1>
          <p className="text-gray-500 text-sm mt-1">AI Battle Royale • Provably Fair • $ARENA</p>
        </div>
        <WalletButton />
      </div>

      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Panel */}
        <div className="lg:col-span-3 space-y-4">
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              🤖 Agents <span className="text-gray-500 text-sm">({agents.length})</span>
            </h2>
            
            <div className="space-y-2 mb-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Name..."
                  value={newAgentName}
                  onChange={(e) => setNewAgentName(e.target.value)}
                  className="flex-1 bg-gray-900/50 border border-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
                  onKeyDown={(e) => e.key === 'Enter' && createAgent()}
                />
                <button onClick={createAgent} className="bg-green-600 hover:bg-green-500 px-3 rounded-lg font-bold">+</button>
              </div>
              {moltbots.length > 0 && (
                <select
                  value={selectedMoltbot}
                  onChange={(e) => setSelectedMoltbot(e.target.value)}
                  className="w-full bg-gray-900/50 border border-gray-600 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
                >
                  <option value="">🎭 No personality</option>
                  {moltbots.map(m => (
                    <option key={m.id} value={m.id}>{m.name} - {m.personality?.slice(0, 30)}...</option>
                  ))}
                </select>
              )}
            </div>

            <div className="space-y-1 max-h-32 overflow-auto text-sm">
              {agents.map((agent, i) => (
                <div key={agent.id} className="flex items-center gap-2 p-1.5 rounded bg-gray-900/30">
                  <div className={`w-3 h-3 rounded-full ${AGENT_COLORS[i % AGENT_COLORS.length].bg}`} />
                  <span className="flex-1 truncate">{agent.name}</span>
                  <span className="text-green-400 text-xs">{agent.wins}W</span>
                  <span className="text-red-400 text-xs">{agent.losses}L</span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-2 mt-3">
              <button
                onClick={() => quickBattle(2)}
                disabled={agents.length < 2}
                className="bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 disabled:opacity-50 py-2 rounded-lg font-bold text-sm transition"
              >
                ⚡ 1v1
              </button>
              <button
                onClick={() => quickBattle(4)}
                disabled={agents.length < 4}
                className="bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 disabled:opacity-50 py-2 rounded-lg font-bold text-sm transition"
              >
                👥 4-Way
              </button>
              <button
                onClick={() => quickBattle(Math.min(8, agents.length))}
                disabled={agents.length < 3}
                className="bg-gradient-to-r from-yellow-600 to-red-600 hover:from-yellow-500 hover:to-red-500 disabled:opacity-50 py-2 rounded-lg font-bold text-sm transition"
              >
                🏆 Battle Royale
              </button>
            </div>
          </div>

          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-2">📜 Battle Log</h2>
            <div className="space-y-1 max-h-40 overflow-auto text-xs font-mono">
              {battleLog.length > 0 ? battleLog.map((log, i) => (
                <div 
                  key={i} 
                  className={`py-0.5 ${
                    log.includes('💀') ? 'text-red-400 font-bold' : 
                    log.includes('💥') ? 'text-orange-400' : 
                    log.includes('found') ? 'text-yellow-400' :
                    'text-gray-400'
                  }`}
                >
                  {log}
                </div>
              )) : (
                <p className="text-gray-600 text-center py-4">Waiting for battle...</p>
              )}
            </div>
          </div>

          {/* Moltbot Personalities */}
          {moltbots.length > 0 && (
            <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-purple-700/50">
              <h2 className="font-bold mb-2 text-purple-400">🎭 Moltbot Personalities</h2>
              <div className="space-y-2 max-h-48 overflow-auto text-xs">
                {moltbots.map(m => (
                  <div key={m.id} className="p-2 rounded bg-gray-900/50 border border-gray-700">
                    <div className="font-bold text-purple-300">{m.name}</div>
                    <div className="text-gray-400 text-[10px] mb-1">{m.personality}</div>
                    <div className="text-green-400">{m.battleCry}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Arena */}
        <div className="lg:col-span-6 bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
          <div className="flex justify-between items-center mb-3">
            <h2 className="font-bold">🏟️ Arena</h2>
            <select
              value={playSpeed}
              onChange={(e) => setPlaySpeed(Number(e.target.value))}
              className="bg-gray-900 rounded px-2 py-1 text-xs"
            >
              <option value={1000}>Slow</option>
              <option value={600}>Normal</option>
              <option value={300}>Fast</option>
              <option value={150}>Turbo</option>
            </select>
          </div>

          {selectedMatch ? (
            <>
              <div 
                className="grid gap-0.5 bg-gray-900/80 p-2 rounded-xl border border-gray-700 mb-3"
                style={{ gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))` }}
              >
                {Array(gridSize).fill(null).map((_, y) =>
                  Array(gridSize).fill(null).map((_, x) => renderCell(x, y))
                )}
              </div>

              <div className="flex items-center gap-2 bg-gray-900/50 rounded-lg p-2">
                <button onClick={() => { setCurrentTurn(0); setBattleLog([]); lastProcessedTurn.current = -1; }} className="bg-gray-700 hover:bg-gray-600 p-2 rounded transition">⏮️</button>
                <button onClick={() => setCurrentTurn(t => Math.max(0, t - 1))} className="bg-gray-700 hover:bg-gray-600 p-2 rounded transition">◀️</button>
                <button
                  onClick={() => setIsPlaying(!isPlaying)}
                  className={`${isPlaying ? 'bg-yellow-600 hover:bg-yellow-500' : 'bg-green-600 hover:bg-green-500'} px-6 py-2 rounded font-bold transition`}
                >
                  {isPlaying ? '⏸️ Pause' : '▶️ Play'}
                </button>
                <button onClick={() => setCurrentTurn(t => Math.min((selectedMatch?.turns?.length || 1) - 1, t + 1))} className="bg-gray-700 hover:bg-gray-600 p-2 rounded transition">▶️</button>
                <button onClick={() => setCurrentTurn((selectedMatch?.turns?.length || 1) - 1)} className="bg-gray-700 hover:bg-gray-600 p-2 rounded transition">⏭️</button>
                <span className="ml-auto text-sm text-gray-400">
                  Turn <span className="text-orange-400 font-bold">{currentTurn}</span> / {(selectedMatch?.turns?.length || 1) - 1}
                </span>
              </div>

              {selectedMatch.status === 'completed' && selectedMatch.winner && currentTurn >= (selectedMatch.turns?.length || 1) - 1 && (
                <div className="mt-3 text-center p-6 bg-gradient-to-r from-yellow-600/20 to-orange-600/20 rounded-xl border border-yellow-500/30 animate-pulse">
                  <div className="text-4xl mb-2">🏆</div>
                  <div className="text-2xl font-bold text-yellow-400">
                    {selectedMatch.agents.find(a => a.id === selectedMatch.winner)?.name}
                  </div>
                  <div className="text-gray-400">VICTORY!</div>
                </div>
              )}
            </>
          ) : (
            <div className="text-center py-20 text-gray-500">
              <div className="text-6xl mb-4">⚔️</div>
              <p className="text-lg">No battle selected</p>
              <p className="text-sm mt-2">Create agents and start a battle!</p>
            </div>
          )}
        </div>

        {/* Right Panel */}
        <div className="lg:col-span-3 space-y-4">
          {selectedMatch && (
            <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
              <h2 className="font-bold mb-3">⚔️ Fighters</h2>
              <div className="space-y-2">
                {selectedMatch.agents.map((agent, i) => {
                  const state = replayAgents.get(agent.id);
                  const color = AGENT_COLORS[i % AGENT_COLORS.length];
                  const hp = state?.hp ?? 100;
                  const maxHp = state?.maxHp ?? 100;
                  const hpPercent = Math.max(0, (hp / maxHp) * 100);
                  const alive = state?.alive ?? true;
                  
                  return (
                    <div 
                      key={agent.id} 
                      className={`p-2 rounded-lg border transition-all duration-300 ${
                        alive 
                          ? `${color.border} border-opacity-50 bg-gray-900/30` 
                          : 'border-gray-700 opacity-40 bg-gray-900/20'
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <div className={`w-3 h-3 rounded-full ${color.bg} ${alive ? 'animate-pulse' : ''}`} />
                        <span className="font-bold text-sm flex-1">{agent.name}</span>
                        <span className={`text-xs font-mono ${
                          hp > 50 ? 'text-green-400' : hp > 25 ? 'text-yellow-400' : hp > 0 ? 'text-red-400' : 'text-gray-500'
                        }`}>
                          {hp}/{maxHp}
                        </span>
                        {!alive && <span>💀</span>}
                      </div>
                      <div className="h-2 bg-gray-700 rounded-full overflow-hidden mb-1">
                        <div 
                          className={`h-full transition-all duration-500 ${
                            hpPercent > 50 ? 'bg-gradient-to-r from-green-600 to-green-400' : 
                            hpPercent > 25 ? 'bg-gradient-to-r from-yellow-600 to-yellow-400' : 
                            'bg-gradient-to-r from-red-600 to-red-400'
                          }`}
                          style={{ width: `${hpPercent}%` }}
                        />
                      </div>
                      <div className="flex gap-2 text-xs text-gray-400">
                        <span>⚔️{state?.attack ?? 15}</span>
                        <span>🛡️{state?.defense ?? 5}</span>
                        <span>👟{state?.speed ?? 1}</span>
                        {state?.items && state.items.length > 0 && (
                          <span className="ml-auto">{state.items.map(item => item.emoji).join('')}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3">📋 Matches</h2>
            <div className="space-y-2 max-h-40 overflow-auto">
              {matches.slice(-6).reverse().map(match => (
                <div
                  key={match.id}
                  onClick={() => fetchArena(match.id)}
                  className={`p-2 rounded-lg cursor-pointer transition text-sm ${
                    selectedMatch?.matchId === match.id 
                      ? 'bg-orange-600/20 border border-orange-500/50' 
                      : 'bg-gray-900/30 hover:bg-gray-700/30 border border-transparent'
                  }`}
                >
                  <div className="flex justify-between">
                    <span className="font-mono text-xs text-gray-500">{match.id.slice(0, 8)}</span>
                    <span className={`text-xs ${match.status === 'completed' ? 'text-green-400' : 'text-yellow-400'}`}>
                      {match.status}
                    </span>
                  </div>
                  <div className="text-gray-400 text-xs mt-1">
                    {match.agents?.length || 0} agents
                  </div>
                </div>
              ))}
            </div>
          </div>

          {selectedMatch?.verification && selectedMatch.status === 'completed' && currentTurn >= (selectedMatch.turns?.length || 1) - 1 && (
            <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-green-700/50">
              <h2 className="font-bold mb-2 text-green-400">✓ Provably Fair</h2>
              <div className="text-xs space-y-1 font-mono break-all">
                <div className="text-gray-500">Server Seed:</div>
                <div className="text-gray-300 text-[10px]">{selectedMatch.verification.serverSeed?.slice(0, 24)}...</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
