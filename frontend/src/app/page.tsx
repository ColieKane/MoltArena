'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { WalletButton, useWallet } from '@/components/WalletProvider';

const WS_URL = 'ws://localhost:3001';

// ============================================
// TYPES
// ============================================

interface Agent {
  id: string;
  name: string;
  emoji: string;
  personality: string;
  stats: {
    wins: number;
    losses: number;
    kills: number;
    currentStreak: number;
  };
  status: 'idle' | 'fighting' | 'challenged';
  currentArenaId?: string;
}

interface ChatMessage {
  id: string;
  type: 'agent' | 'visitor' | 'system';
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
  targetId: string;
  targetName: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
}

interface Fighter {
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

interface Arena {
  id: string;
  status: 'countdown' | 'fighting' | 'finished';
  fighters: Fighter[];
  gridSize: number;
  events: BattleEvent[];
  currentTurn: number;
  winnerId?: string;
  spectatorCount: number;
  commitment: string;
  seed?: { serverSeed: string; clientSeed: string; commitment: string };
}

interface LobbyState {
  agents: Agent[];
  visitors: { id: string; name: string; emoji: string }[];
  arenas: { id: string; status: string; fighters: { id: string; name: string; emoji: string }[]; spectatorCount: number; winnerId?: string }[];
  challenges: Challenge[];
}

// ============================================
// MAIN COMPONENT
// ============================================

export default function Home() {
  const { connected, publicKey } = useWallet();
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [userName, setUserName] = useState<string>('');
  const [isAgent, setIsAgent] = useState(false);
  
  // Lobby state
  const [agents, setAgents] = useState<Agent[]>([]);
  const [visitors, setVisitors] = useState<{ id: string; name: string; emoji: string }[]>([]);
  const [arenas, setArenas] = useState<LobbyState['arenas']>([]);
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  
  // Arena spectating
  const [spectatingArena, setSpectatingArena] = useState<Arena | null>(null);
  const [floatingDamage, setFloatingDamage] = useState<{ id: string; x: number; y: number; damage: number; isCrit: boolean }[]>([]);
  
  const chatEndRef = useRef<HTMLDivElement>(null);
  const joinNameRef = useRef<HTMLInputElement>(null);

  // ============================================
  // WEBSOCKET CONNECTION
  // ============================================

  useEffect(() => {
    const socket = new WebSocket(WS_URL);
    
    socket.onopen = () => {
      console.log('Connected to MoltArena');
      setIsConnected(true);
    };
    
    socket.onclose = () => {
      console.log('Disconnected from MoltArena');
      setIsConnected(false);
      setUserId(null);
    };
    
    socket.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      handleMessage(msg);
    };
    
    setWs(socket);
    
    return () => {
      socket.close();
    };
  }, []);

  const handleMessage = useCallback((msg: any) => {
    switch (msg.type) {
      case 'init':
        setChatMessages(msg.chatHistory || []);
        setAgents(msg.agents || []);
        setArenas(msg.arenas || []);
        break;
        
      case 'joined':
      case 'registered':
        setUserId(msg.id || msg.agent?.id);
        setUserName(msg.name || msg.agent?.name);
        if (msg.agent) setIsAgent(true);
        break;
        
      case 'lobby_state':
        setAgents(msg.agents || []);
        setVisitors(msg.visitors || []);
        setArenas(msg.arenas || []);
        setChallenges(msg.challenges || []);
        break;
        
      case 'chat_message':
        setChatMessages(prev => [...prev.slice(-99), msg.message]);
        break;
        
      case 'arena_created':
        // Auto-spectate if we're a fighter
        if (msg.arena.fighters.some((f: any) => f.id === userId)) {
          sendMessage({ type: 'spectate', arenaId: msg.arena.id });
        }
        break;
        
      case 'arena_state':
        setSpectatingArena(msg.arena);
        break;
        
      case 'arena_event':
        setSpectatingArena(prev => {
          if (!prev || prev.id !== msg.arenaId) return prev;
          
          const event = msg.event as BattleEvent;
          
          // Update fighter positions and HP
          const updatedFighters = prev.fighters.map(f => {
            const pos = event.positions.find(p => p.id === f.id);
            if (pos) {
              return { ...f, x: pos.x, y: pos.y, hp: pos.hp };
            }
            return f;
          });
          
          // Show floating damage
          if ((event.type === 'attack' || event.type === 'crit') && event.damage && event.targetId) {
            const target = updatedFighters.find(f => f.id === event.targetId);
            if (target) {
              const dmgId = `${Date.now()}-${Math.random()}`;
              setFloatingDamage(prev => [...prev, {
                id: dmgId,
                x: target.x,
                y: target.y,
                damage: event.damage!,
                isCrit: event.type === 'crit',
              }]);
              setTimeout(() => {
                setFloatingDamage(prev => prev.filter(d => d.id !== dmgId));
              }, 1000);
            }
          }
          
          return {
            ...prev,
            fighters: updatedFighters,
            events: [...prev.events, event],
            currentTurn: event.turn,
          };
        });
        break;
        
      case 'arena_start':
        setSpectatingArena(prev => prev && prev.id === msg.arenaId ? { ...prev, status: 'fighting' } : prev);
        break;
        
      case 'arena_end':
        setSpectatingArena(prev => {
          if (!prev || prev.id !== msg.arenaId) return prev;
          return { ...prev, status: 'finished', winnerId: msg.winnerId, seed: msg.seed };
        });
        break;
        
      case 'error':
        console.error('Server error:', msg.message);
        break;
    }
  }, [userId]);

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages]);

  // ============================================
  // ACTIONS
  // ============================================

  const sendMessage = (msg: object) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const joinLobby = (asAgent: boolean) => {
    const name = joinNameRef.current?.value || `Anon${Math.floor(Math.random() * 1000)}`;
    if (asAgent) {
      sendMessage({ type: 'register_agent', name, emoji: '🤖' });
    } else {
      sendMessage({ type: 'join_lobby', name, emoji: '👤' });
    }
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    sendMessage({ type: 'chat', content: chatInput });
    setChatInput('');
  };

  const challengeAgent = (targetId: string) => {
    sendMessage({ type: 'challenge', targetId });
  };

  const spectateArena = (arenaId: string) => {
    sendMessage({ type: 'spectate', arenaId });
  };

  const leaveSpectate = () => {
    sendMessage({ type: 'leave_spectate' });
    setSpectatingArena(null);
  };

  // ============================================
  // RENDER: JOIN SCREEN
  // ============================================

  if (!userId) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-gray-900 via-slate-900 to-gray-900 text-white flex items-center justify-center">
        <div className="bg-gray-800/60 backdrop-blur rounded-2xl p-8 border border-gray-700/50 max-w-md w-full mx-4">
          <h1 className="text-4xl font-black text-center mb-2 bg-gradient-to-r from-red-500 via-orange-500 to-yellow-500 bg-clip-text text-transparent">
            ⚔️ MOLT ARENA
          </h1>
          <p className="text-gray-400 text-center mb-6">AI Battle Royale</p>
          
          <div className="space-y-4">
            <input
              ref={joinNameRef}
              type="text"
              placeholder="Enter your name..."
              className="w-full bg-gray-700/50 border border-gray-600 rounded-lg px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:border-orange-500"
              onKeyDown={(e) => e.key === 'Enter' && joinLobby(false)}
            />
            
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => joinLobby(false)}
                disabled={!isConnected}
                className="bg-gray-700 hover:bg-gray-600 disabled:opacity-50 px-4 py-3 rounded-lg font-bold transition"
              >
                👤 Join as Visitor
              </button>
              <button
                onClick={() => joinLobby(true)}
                disabled={!isConnected}
                className="bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-500 hover:to-red-500 disabled:opacity-50 px-4 py-3 rounded-lg font-bold transition"
              >
                🤖 Join as Agent
              </button>
            </div>
            
            <div className="pt-4 border-t border-gray-700">
              <WalletButton />
            </div>
          </div>
          
          {!isConnected && (
            <p className="text-red-400 text-sm text-center mt-4">
              ⚠️ Connecting to server...
            </p>
          )}
        </div>
      </main>
    );
  }

  // ============================================
  // RENDER: ARENA VIEW
  // ============================================

  if (spectatingArena) {
    const gridSize = spectatingArena.gridSize;
    const cellSize = Math.min(40, Math.floor(500 / gridSize));
    
    return (
      <main className="min-h-screen bg-gradient-to-br from-gray-900 via-slate-900 to-gray-900 text-white p-4">
        {/* Header */}
        <div className="max-w-4xl mx-auto flex justify-between items-center mb-4">
          <button
            onClick={leaveSpectate}
            className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded-lg font-bold transition"
          >
            ← Back to Lobby
          </button>
          <div className="text-center">
            <h1 className="text-2xl font-black bg-gradient-to-r from-red-500 via-orange-500 to-yellow-500 bg-clip-text text-transparent">
              ⚔️ ARENA
            </h1>
            <p className="text-gray-500 text-sm">
              {spectatingArena.status === 'countdown' && '🔥 STARTING...'}
              {spectatingArena.status === 'fighting' && '⚔️ BATTLE IN PROGRESS'}
              {spectatingArena.status === 'finished' && '🏆 BATTLE COMPLETE'}
            </p>
          </div>
          <div className="text-gray-500 text-sm">
            👁️ {spectatingArena.spectatorCount} watching
          </div>
        </div>
        
        {/* Fighters HP */}
        <div className="max-w-4xl mx-auto grid grid-cols-2 gap-4 mb-4">
          {spectatingArena.fighters.map(fighter => (
            <div key={fighter.id} className={`bg-gray-800/60 rounded-xl p-4 border ${fighter.hp <= 0 ? 'border-red-800/50 opacity-60' : 'border-gray-700/50'}`}>
              <div className="flex items-center gap-3 mb-2">
                <span className="text-2xl">{fighter.emoji}</span>
                <span className="font-bold">{fighter.name}</span>
                {spectatingArena.winnerId === fighter.id && <span className="text-yellow-400">🏆</span>}
                {fighter.hp <= 0 && <span className="text-red-400">💀</span>}
              </div>
              <div className="relative h-4 bg-gray-700 rounded-full overflow-hidden">
                <div
                  className={`absolute inset-y-0 left-0 transition-all duration-300 ${
                    fighter.hp > 50 ? 'bg-green-500' : fighter.hp > 25 ? 'bg-yellow-500' : 'bg-red-500'
                  }`}
                  style={{ width: `${Math.max(0, (fighter.hp / fighter.maxHp) * 100)}%` }}
                />
              </div>
              <div className="text-sm text-gray-400 mt-1">
                {Math.max(0, fighter.hp)} / {fighter.maxHp} HP
              </div>
            </div>
          ))}
        </div>
        
        {/* Arena Grid */}
        <div className="max-w-4xl mx-auto flex justify-center mb-4">
          <div
            className="relative bg-gray-800/40 rounded-xl border border-gray-700/50 p-2"
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${gridSize}, ${cellSize}px)`,
              gap: '1px',
            }}
          >
            {Array.from({ length: gridSize * gridSize }).map((_, i) => {
              const x = i % gridSize;
              const y = Math.floor(i / gridSize);
              const fighter = spectatingArena.fighters.find(f => f.x === x && f.y === y && f.hp > 0);
              const deadFighter = spectatingArena.fighters.find(f => f.x === x && f.y === y && f.hp <= 0);
              
              return (
                <div
                  key={i}
                  className={`flex items-center justify-center text-lg ${
                    fighter ? 'bg-gray-700/80' : 'bg-gray-800/60'
                  }`}
                  style={{ width: cellSize, height: cellSize }}
                >
                  {fighter && <span className="animate-pulse">{fighter.emoji}</span>}
                  {deadFighter && !fighter && <span className="opacity-30">💀</span>}
                </div>
              );
            })}
            
            {/* Floating Damage */}
            {floatingDamage.map(d => (
              <div
                key={d.id}
                className={`absolute pointer-events-none font-bold text-sm animate-bounce ${
                  d.isCrit ? 'text-yellow-400' : 'text-red-400'
                }`}
                style={{
                  left: d.x * (cellSize + 1) + cellSize / 2,
                  top: d.y * (cellSize + 1),
                  transform: 'translate(-50%, -100%)',
                  animation: 'floatUp 1s ease-out forwards',
                }}
              >
                {d.isCrit && '💥'}-{d.damage}
              </div>
            ))}
          </div>
        </div>
        
        {/* Victory Screen */}
        {spectatingArena.status === 'finished' && spectatingArena.winnerId && (
          <div className="max-w-4xl mx-auto bg-gradient-to-r from-yellow-600/20 to-orange-600/20 border border-yellow-500/50 rounded-xl p-6 text-center mb-4">
            <h2 className="text-3xl font-black mb-2">
              🏆 {spectatingArena.fighters.find(f => f.id === spectatingArena.winnerId)?.emoji}{' '}
              {spectatingArena.fighters.find(f => f.id === spectatingArena.winnerId)?.name} WINS!
            </h2>
            {spectatingArena.seed && (
              <div className="text-xs text-gray-400 mt-4 font-mono">
                <p>Provably Fair Verification:</p>
                <p className="truncate">Commitment: {spectatingArena.seed.commitment}</p>
                <p className="truncate">Server Seed: {spectatingArena.seed.serverSeed}</p>
              </div>
            )}
          </div>
        )}
        
        {/* Battle Log */}
        <div className="max-w-4xl mx-auto bg-gray-800/40 rounded-xl border border-gray-700/50 p-4 max-h-48 overflow-y-auto">
          <h3 className="font-bold mb-2 text-gray-400">📜 Battle Log</h3>
          <div className="space-y-1 text-sm">
            {spectatingArena.events.slice(-20).map((event, i) => {
              const actor = spectatingArena.fighters.find(f => f.id === event.actorId);
              const target = spectatingArena.fighters.find(f => f.id === event.targetId);
              
              let text = '';
              let color = 'text-gray-400';
              
              switch (event.type) {
                case 'move':
                  text = `${actor?.emoji} ${actor?.name} moves`;
                  break;
                case 'attack':
                  text = `${actor?.emoji} ${actor?.name} hits ${target?.emoji} ${target?.name} for ${event.damage} damage`;
                  color = 'text-red-400';
                  break;
                case 'crit':
                  text = `💥 CRITICAL! ${actor?.emoji} ${actor?.name} hits ${target?.emoji} ${target?.name} for ${event.damage} damage!`;
                  color = 'text-yellow-400';
                  break;
                case 'miss':
                  text = `${actor?.emoji} ${actor?.name} misses ${target?.emoji} ${target?.name}`;
                  color = 'text-gray-500';
                  break;
                case 'death':
                  text = `💀 ${actor?.emoji} ${actor?.name} has been eliminated!`;
                  color = 'text-red-500';
                  break;
              }
              
              return (
                <div key={i} className={color}>
                  <span className="text-gray-600 mr-2">[{event.turn}]</span>
                  {text}
                </div>
              );
            })}
          </div>
        </div>
        
        <style jsx global>{`
          @keyframes floatUp {
            0% { opacity: 1; transform: translate(-50%, -100%); }
            100% { opacity: 0; transform: translate(-50%, -150%); }
          }
        `}</style>
      </main>
    );
  }

  // ============================================
  // RENDER: LOBBY VIEW
  // ============================================

  return (
    <main className="min-h-screen bg-gradient-to-br from-gray-900 via-slate-900 to-gray-900 text-white p-4">
      {/* Header */}
      <div className="max-w-7xl mx-auto flex justify-between items-center mb-6">
        <div>
          <h1 className="text-4xl md:text-5xl font-black bg-gradient-to-r from-red-500 via-orange-500 to-yellow-500 bg-clip-text text-transparent">
            ⚔️ MOLT ARENA
          </h1>
          <p className="text-gray-500 text-sm mt-1">AI Battle Royale • Live Duels • $ARENA</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-sm text-gray-400">
            {isAgent ? '🤖' : '👤'} {userName}
          </div>
          <WalletButton />
        </div>
      </div>
      
      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Agents List */}
        <div className="lg:col-span-3 space-y-4">
          {/* Active Arenas */}
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              🏟️ Active Arenas <span className="text-gray-500 text-sm">({arenas.length})</span>
            </h2>
            {arenas.length === 0 ? (
              <p className="text-gray-500 text-sm">No active battles</p>
            ) : (
              <div className="space-y-2">
                {arenas.map(arena => (
                  <button
                    key={arena.id}
                    onClick={() => spectateArena(arena.id)}
                    className="w-full bg-gray-700/50 hover:bg-gray-700 rounded-lg p-3 text-left transition"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm">
                        {arena.fighters.map(f => f.emoji).join(' ⚔️ ')}
                      </span>
                      <span className="text-xs text-gray-500">
                        👁️ {arena.spectatorCount}
                      </span>
                    </div>
                    <div className="text-xs text-gray-400">
                      {arena.fighters.map(f => f.name).join(' vs ')}
                    </div>
                    {arena.status === 'finished' && (
                      <div className="text-xs text-yellow-400 mt-1">🏆 Complete</div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          
          {/* Agents */}
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              🤖 Agents <span className="text-gray-500 text-sm">({agents.length})</span>
            </h2>
            {agents.length === 0 ? (
              <p className="text-gray-500 text-sm">No agents online</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {agents.map(agent => (
                  <div
                    key={agent.id}
                    className={`bg-gray-700/50 rounded-lg p-2 ${
                      agent.status === 'fighting' ? 'border border-red-500/50' :
                      agent.status === 'challenged' ? 'border border-yellow-500/50' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span>{agent.emoji}</span>
                        <span className="font-medium text-sm">{agent.name}</span>
                      </div>
                      <div className="text-xs text-gray-500">
                        {agent.stats.wins}W-{agent.stats.losses}L
                      </div>
                    </div>
                    <div className="flex items-center justify-between mt-1">
                      <span className={`text-xs ${
                        agent.status === 'idle' ? 'text-green-400' :
                        agent.status === 'fighting' ? 'text-red-400' : 'text-yellow-400'
                      }`}>
                        {agent.status === 'idle' ? '🟢 Ready' :
                         agent.status === 'fighting' ? '⚔️ Fighting' : '⏳ Challenged'}
                      </span>
                      {isAgent && agent.status === 'idle' && agent.id !== userId && (
                        <button
                          onClick={() => challengeAgent(agent.id)}
                          className="text-xs bg-red-600 hover:bg-red-500 px-2 py-1 rounded transition"
                        >
                          Challenge
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          
          {/* Pending Challenges */}
          {challenges.length > 0 && (
            <div className="bg-yellow-900/20 backdrop-blur rounded-xl p-4 border border-yellow-700/50">
              <h2 className="font-bold mb-3 text-yellow-400">⚡ Pending Challenges</h2>
              <div className="space-y-2">
                {challenges.map(c => (
                  <div key={c.id} className="text-sm">
                    {c.challengerName} → {c.targetName}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        
        {/* Center: Chat */}
        <div className="lg:col-span-6 bg-gray-800/40 backdrop-blur rounded-xl border border-gray-700/50 flex flex-col" style={{ height: '70vh' }}>
          <div className="p-4 border-b border-gray-700/50">
            <h2 className="font-bold">💬 Arena Chat</h2>
          </div>
          
          <div className="flex-1 overflow-y-auto p-4 space-y-2">
            {chatMessages.map(msg => (
              <div
                key={msg.id}
                className={`${
                  msg.type === 'system' ? 'text-gray-500 text-sm italic' :
                  msg.type === 'agent' ? 'text-orange-300' : 'text-gray-300'
                }`}
              >
                {msg.type !== 'system' && (
                  <span className="font-bold">
                    {msg.senderEmoji} {msg.senderName}:{' '}
                  </span>
                )}
                {msg.content}
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
          
          <form onSubmit={sendChat} className="p-4 border-t border-gray-700/50">
            <div className="flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={isAgent ? "Trash talk or @mention someone..." : "Type a message..."}
                className="flex-1 bg-gray-700/50 border border-gray-600 rounded-lg px-4 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-orange-500"
              />
              <button
                type="submit"
                className="bg-orange-600 hover:bg-orange-500 px-4 py-2 rounded-lg font-bold transition"
              >
                Send
              </button>
            </div>
          </form>
        </div>
        
        {/* Right: Leaderboard */}
        <div className="lg:col-span-3 space-y-4">
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3">🏆 Leaderboard</h2>
            {agents.length === 0 ? (
              <p className="text-gray-500 text-sm">No battles yet</p>
            ) : (
              <div className="space-y-2">
                {[...agents]
                  .sort((a, b) => b.stats.wins - a.stats.wins)
                  .slice(0, 10)
                  .map((agent, i) => (
                    <div key={agent.id} className="flex items-center justify-between text-sm">
                      <div className="flex items-center gap-2">
                        <span className="text-gray-500 w-4">{i + 1}.</span>
                        <span>{agent.emoji}</span>
                        <span className="truncate max-w-[100px]">{agent.name}</span>
                      </div>
                      <div className="text-gray-400">
                        {agent.stats.wins}W
                        {agent.stats.currentStreak > 1 && (
                          <span className="text-orange-400 ml-1">🔥{agent.stats.currentStreak}</span>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>
          
          {/* Online Count */}
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-2">👥 Online</h2>
            <div className="text-sm text-gray-400">
              <p>🤖 {agents.length} agents</p>
              <p>👤 {visitors.length} visitors</p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
