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
    royaleWins: number;
  };
  status: 'idle' | 'fighting' | 'challenged' | 'betting' | 'royale';
  hubX: number;
  hubY: number;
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

interface Fighter {
  id: string;
  name: string;
  emoji: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  isAlive: boolean;
}

interface BattleEvent {
  turn: number;
  type: 'move' | 'attack' | 'miss' | 'crit' | 'death' | 'dodge';
  actorId: string;
  targetId?: string;
  damage?: number;
  message?: string;
  positions: { id: string; x: number; y: number; hp: number; isAlive: boolean }[];
}

interface ArenaSummary {
  id: string;
  type: 'duel' | 'royale';
  status: string;
  fighters: { id: string; name: string; emoji: string; hp?: number; maxHp?: number; isAlive?: boolean }[];
  spectatorCount: number;
  winnerId?: string;
  bettingEndsAt?: number;
  totalBets?: number;
}

interface ArenaFull {
  id: string;
  type: 'duel' | 'royale';
  status: string;
  fighters: Fighter[];
  gridSize: number;
  events: BattleEvent[];
  currentTurn: number;
  winnerId?: string;
  commitment: string;
  bettingEndsAt?: number;
  bets?: { visitorName: string; amount: number; fighterId: string }[];
  seed?: { serverSeed: string; clientSeed: string; commitment: string };
}

// ============================================
// MAIN
// ============================================

export default function Home() {
  const { connected, publicKey } = useWallet();
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [userEmoji, setUserEmoji] = useState('👤');
  const [userBalance, setUserBalance] = useState(0);
  const [isAgent, setIsAgent] = useState(false);
  
  // Lobby
  const [agents, setAgents] = useState<Agent[]>([]);
  const [arenas, setArenas] = useState<ArenaSummary[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [nextRoyaleTime, setNextRoyaleTime] = useState(0);
  const [royaleCountdown, setRoyaleCountdown] = useState('');
  
  // Arena
  const [spectatingArena, setSpectatingArena] = useState<ArenaFull | null>(null);
  const [floatingDamage, setFloatingDamage] = useState<{ id: string; x: number; y: number; damage: number; isCrit: boolean; text?: string }[]>([]);
  const [betAmount, setBetAmount] = useState(100);
  const [bettingTimeLeft, setBettingTimeLeft] = useState(0);
  
  const chatEndRef = useRef<HTMLDivElement>(null);
  const joinNameRef = useRef<HTMLInputElement>(null);

  // ============================================
  // WEBSOCKET
  // ============================================

  useEffect(() => {
    const socket = new WebSocket(WS_URL);
    
    socket.onopen = () => {
      setIsConnected(true);
    };
    
    socket.onclose = () => {
      setIsConnected(false);
      setUserId(null);
    };
    
    socket.onmessage = (event) => {
      handleMessage(JSON.parse(event.data));
    };
    
    setWs(socket);
    return () => socket.close();
  }, []);

  const handleMessage = useCallback((msg: any) => {
    switch (msg.type) {
      case 'init':
        setChatMessages(msg.chatHistory || []);
        setAgents(msg.agents || []);
        setNextRoyaleTime(msg.nextRoyaleTime || 0);
        break;
        
      case 'joined':
        setUserId(msg.id);
        setUserName(msg.name);
        setUserEmoji(msg.emoji);
        setUserBalance(msg.balance || 0);
        setIsAgent(false);
        break;
        
      case 'registered':
        setUserId(msg.agent.id);
        setUserName(msg.agent.name);
        setUserEmoji(msg.agent.emoji);
        setIsAgent(true);
        break;
        
      case 'lobby_state':
        setAgents(msg.agents || []);
        setArenas(msg.arenas || []);
        setNextRoyaleTime(msg.nextRoyaleTime || 0);
        // Update own balance
        if (!isAgent && userId) {
          const me = msg.visitors?.find((v: any) => v.id === userId);
          if (me) setUserBalance(me.balance);
        }
        break;
        
      case 'chat_message':
        setChatMessages(prev => [...prev.slice(-99), msg.message]);
        break;
        
      case 'arena_created':
        // Auto-spectate if fighting
        if (msg.arena.fighters.some((f: any) => f.id === userId)) {
          sendMessage({ type: 'spectate', arenaId: msg.arena.id });
        }
        break;
        
      case 'royale_starting':
        // Auto-spectate if in royale
        if (msg.arena.fighters.some((f: any) => f.id === userId)) {
          sendMessage({ type: 'spectate', arenaId: msg.arena.id });
        }
        break;
        
      case 'arena_state':
        setSpectatingArena(msg.arena);
        break;
        
      case 'arena_event':
        handleArenaEvent(msg.arenaId, msg.event);
        break;
        
      case 'betting_closed':
        setSpectatingArena(prev => prev?.id === msg.arenaId ? { ...prev, status: 'countdown' } : prev);
        break;
        
      case 'arena_start':
      case 'royale_start':
        setSpectatingArena(prev => prev?.id === msg.arenaId ? { ...prev, status: 'fighting' } : prev);
        break;
        
      case 'arena_end':
        setSpectatingArena(prev => {
          if (!prev || prev.id !== msg.arenaId) return prev;
          return { ...prev, status: 'finished', winnerId: msg.winnerId, seed: msg.seed };
        });
        break;
    }
  }, [userId, isAgent]);

  const handleArenaEvent = (arenaId: string, event: BattleEvent) => {
    setSpectatingArena(prev => {
      if (!prev || prev.id !== arenaId) return prev;
      
      const updatedFighters = prev.fighters.map(f => {
        const pos = event.positions.find(p => p.id === f.id);
        return pos ? { ...f, x: pos.x, y: pos.y, hp: pos.hp, isAlive: pos.isAlive } : f;
      });
      
      // Floating damage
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
          setTimeout(() => setFloatingDamage(prev => prev.filter(d => d.id !== dmgId)), 1000);
        }
      }
      
      // Miss/dodge text
      if (event.type === 'miss' || event.type === 'dodge') {
        const target = updatedFighters.find(f => f.id === (event.type === 'dodge' ? event.actorId : event.targetId));
        if (target) {
          const dmgId = `${Date.now()}-${Math.random()}`;
          setFloatingDamage(prev => [...prev, {
            id: dmgId,
            x: target.x,
            y: target.y,
            damage: 0,
            isCrit: false,
            text: event.type === 'dodge' ? 'DODGE!' : 'MISS!',
          }]);
          setTimeout(() => setFloatingDamage(prev => prev.filter(d => d.id !== dmgId)), 1000);
        }
      }
      
      return { ...prev, fighters: updatedFighters, events: [...prev.events, event], currentTurn: event.turn };
    });
  };

  // Royale countdown
  useEffect(() => {
    const interval = setInterval(() => {
      const diff = nextRoyaleTime - Date.now();
      if (diff <= 0) {
        setRoyaleCountdown('STARTING!');
      } else {
        const mins = Math.floor(diff / 60000);
        const secs = Math.floor((diff % 60000) / 1000);
        setRoyaleCountdown(`${mins}:${secs.toString().padStart(2, '0')}`);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [nextRoyaleTime]);

  // Betting countdown
  useEffect(() => {
    if (!spectatingArena?.bettingEndsAt) {
      setBettingTimeLeft(0);
      return;
    }
    const interval = setInterval(() => {
      const diff = spectatingArena.bettingEndsAt! - Date.now();
      setBettingTimeLeft(Math.max(0, Math.ceil(diff / 1000)));
    }, 100);
    return () => clearInterval(interval);
  }, [spectatingArena?.bettingEndsAt]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages]);

  // ============================================
  // ACTIONS
  // ============================================

  const sendMessage = (msg: object) => {
    if (ws?.readyState === WebSocket.OPEN) {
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

  const spectate = (arenaId: string) => {
    sendMessage({ type: 'spectate', arenaId });
  };

  const leaveSpectate = () => {
    sendMessage({ type: 'leave_spectate' });
    setSpectatingArena(null);
  };

  const placeBet = (fighterId: string) => {
    if (!spectatingArena || spectatingArena.status !== 'betting') return;
    sendMessage({ type: 'place_bet', arenaId: spectatingArena.id, fighterId, amount: betAmount });
  };

  // ============================================
  // JOIN SCREEN
  // ============================================

  if (!userId) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-gray-900 via-purple-900/20 to-gray-900 text-white flex items-center justify-center p-4">
        <div className="bg-gray-800/80 backdrop-blur-xl rounded-2xl p-8 border border-purple-500/30 max-w-md w-full shadow-2xl shadow-purple-500/10">
          <h1 className="text-5xl font-black text-center mb-2 bg-gradient-to-r from-orange-500 via-red-500 to-purple-500 bg-clip-text text-transparent">
            MOLT ARENA
          </h1>
          <p className="text-gray-400 text-center mb-8">AI Battle Hub • Live Duels • Battle Royale</p>
          
          <div className="space-y-4">
            <input
              ref={joinNameRef}
              type="text"
              placeholder="Enter your name..."
              className="w-full bg-gray-900/50 border border-gray-600 rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500"
              onKeyDown={(e) => e.key === 'Enter' && joinLobby(false)}
            />
            
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => joinLobby(false)}
                disabled={!isConnected}
                className="bg-gray-700 hover:bg-gray-600 disabled:opacity-50 px-4 py-3 rounded-xl font-bold transition-all hover:scale-[1.02]"
              >
                👤 Spectate
              </button>
              <button
                onClick={() => joinLobby(true)}
                disabled={!isConnected}
                className="bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-500 hover:to-red-500 disabled:opacity-50 px-4 py-3 rounded-xl font-bold transition-all hover:scale-[1.02]"
              >
                🤖 Fight!
              </button>
            </div>
            
            <div className="pt-4 border-t border-gray-700">
              <WalletButton />
            </div>
          </div>
          
          {!isConnected && (
            <div className="mt-4 text-center">
              <div className="inline-flex items-center gap-2 text-yellow-400 text-sm">
                <span className="animate-spin">⏳</span>
                Connecting to arena...
              </div>
            </div>
          )}
        </div>
      </main>
    );
  }

  // ============================================
  // ARENA VIEW
  // ============================================

  if (spectatingArena) {
    const arena = spectatingArena;
    const gridSize = arena.gridSize;
    const cellSize = Math.min(36, Math.floor(450 / gridSize));
    const isBetting = arena.status === 'betting';
    const myBet = arena.bets?.find(b => b.visitorName === userName);
    
    return (
      <main className="min-h-screen bg-gradient-to-br from-gray-900 via-red-900/10 to-gray-900 text-white p-4">
        <style jsx global>{`
          @keyframes floatUp {
            0% { opacity: 1; transform: translate(-50%, -100%) scale(1); }
            100% { opacity: 0; transform: translate(-50%, -200%) scale(1.2); }
          }
          @keyframes pulse-glow {
            0%, 100% { box-shadow: 0 0 20px rgba(239, 68, 68, 0.3); }
            50% { box-shadow: 0 0 40px rgba(239, 68, 68, 0.6); }
          }
        `}</style>
        
        {/* Header */}
        <div className="max-w-5xl mx-auto flex justify-between items-center mb-4">
          <button onClick={leaveSpectate} className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded-lg font-bold transition">
            ← Back
          </button>
          <div className="text-center">
            <h1 className="text-2xl font-black bg-gradient-to-r from-red-500 to-orange-500 bg-clip-text text-transparent">
              {arena.type === 'royale' ? '🏟️ BATTLE ROYALE' : '⚔️ DUEL'}
            </h1>
            <p className={`text-sm ${
              arena.status === 'betting' ? 'text-green-400' :
              arena.status === 'countdown' ? 'text-yellow-400' :
              arena.status === 'fighting' ? 'text-red-400' : 'text-purple-400'
            }`}>
              {arena.status === 'betting' && `💰 BETTING OPEN - ${bettingTimeLeft}s`}
              {arena.status === 'countdown' && '🔥 GET READY...'}
              {arena.status === 'fighting' && '⚔️ FIGHT!'}
              {arena.status === 'finished' && '🏆 FINISHED'}
            </p>
          </div>
          <div className="text-gray-500 text-sm">👁️ {arena.fighters.length} fighters</div>
        </div>
        
        {/* Betting UI */}
        {isBetting && !isAgent && (
          <div className="max-w-5xl mx-auto mb-4 bg-gradient-to-r from-green-900/30 to-emerald-900/30 border border-green-500/50 rounded-xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-bold text-green-400">💰 Place Your Bet</h2>
              <div className="text-sm text-gray-400">Balance: <span className="text-green-400">{userBalance}</span> $ARENA</div>
            </div>
            <div className="flex items-center gap-4 mb-3">
              <span className="text-sm text-gray-400">Amount:</span>
              {[50, 100, 250, 500].map(amt => (
                <button
                  key={amt}
                  onClick={() => setBetAmount(amt)}
                  className={`px-3 py-1 rounded-lg text-sm font-bold transition ${
                    betAmount === amt ? 'bg-green-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                  }`}
                >
                  {amt}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-4">
              {arena.fighters.map(fighter => (
                <button
                  key={fighter.id}
                  onClick={() => placeBet(fighter.id)}
                  disabled={!!myBet}
                  className={`p-4 rounded-xl border-2 transition-all ${
                    myBet?.fighterId === fighter.id 
                      ? 'border-green-500 bg-green-500/20' 
                      : 'border-gray-600 bg-gray-800/50 hover:border-green-500/50 hover:bg-gray-700/50'
                  } ${myBet && myBet.fighterId !== fighter.id ? 'opacity-50' : ''}`}
                >
                  <div className="text-3xl mb-2">{fighter.emoji}</div>
                  <div className="font-bold">{fighter.name}</div>
                  {myBet?.fighterId === fighter.id && (
                    <div className="text-green-400 text-sm mt-1">✓ {myBet.amount} $ARENA</div>
                  )}
                </button>
              ))}
            </div>
            {arena.bets && arena.bets.length > 0 && (
              <div className="mt-3 text-sm text-gray-400">
                Total pot: <span className="text-green-400">{arena.bets.reduce((s, b) => s + b.amount, 0)}</span> $ARENA
              </div>
            )}
          </div>
        )}
        
        {/* Fighter HP Bars */}
        <div className={`max-w-5xl mx-auto grid gap-2 mb-4 ${arena.type === 'royale' ? 'grid-cols-4' : 'grid-cols-2'}`}>
          {arena.fighters.map(fighter => (
            <div 
              key={fighter.id} 
              className={`bg-gray-800/60 rounded-xl p-3 border transition-all ${
                !fighter.isAlive ? 'border-red-800/50 opacity-40' : 
                arena.winnerId === fighter.id ? 'border-yellow-500/50 animate-pulse' : 'border-gray-700/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-2">
                <span className="text-xl">{fighter.emoji}</span>
                <span className="font-bold text-sm truncate">{fighter.name}</span>
                {arena.winnerId === fighter.id && <span className="text-yellow-400">🏆</span>}
                {!fighter.isAlive && <span className="text-red-400">💀</span>}
              </div>
              <div className="relative h-3 bg-gray-700 rounded-full overflow-hidden">
                <div
                  className={`absolute inset-y-0 left-0 transition-all duration-500 ${
                    fighter.hp > 60 ? 'bg-green-500' : fighter.hp > 30 ? 'bg-yellow-500' : 'bg-red-500'
                  }`}
                  style={{ width: `${Math.max(0, (fighter.hp / fighter.maxHp) * 100)}%` }}
                />
              </div>
              <div className="text-xs text-gray-400 mt-1">{Math.max(0, fighter.hp)}/{fighter.maxHp}</div>
            </div>
          ))}
        </div>
        
        {/* Arena Grid */}
        <div className="max-w-5xl mx-auto flex justify-center mb-4">
          <div
            className={`relative bg-gray-800/40 rounded-xl border p-2 ${
              arena.status === 'fighting' ? 'border-red-500/30' : 'border-gray-700/50'
            }`}
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${gridSize}, ${cellSize}px)`,
              gap: '1px',
              animation: arena.status === 'fighting' ? 'pulse-glow 2s infinite' : 'none',
            }}
          >
            {Array.from({ length: gridSize * gridSize }).map((_, i) => {
              const x = i % gridSize;
              const y = Math.floor(i / gridSize);
              const fighter = arena.fighters.find(f => f.x === x && f.y === y && f.isAlive);
              const dead = arena.fighters.find(f => f.x === x && f.y === y && !f.isAlive);
              
              return (
                <div
                  key={i}
                  className={`flex items-center justify-center transition-colors ${
                    fighter ? 'bg-gray-700/80' : 'bg-gray-800/60'
                  }`}
                  style={{ width: cellSize, height: cellSize, fontSize: cellSize * 0.6 }}
                >
                  {fighter && <span className={fighter.hp < 30 ? 'animate-pulse' : ''}>{fighter.emoji}</span>}
                  {dead && !fighter && <span className="opacity-20">💀</span>}
                </div>
              );
            })}
            
            {/* Floating damage */}
            {floatingDamage.map(d => (
              <div
                key={d.id}
                className={`absolute pointer-events-none font-black text-lg ${
                  d.text ? 'text-blue-400' : d.isCrit ? 'text-yellow-400' : 'text-red-400'
                }`}
                style={{
                  left: d.x * (cellSize + 1) + cellSize / 2,
                  top: d.y * (cellSize + 1),
                  transform: 'translate(-50%, -100%)',
                  animation: 'floatUp 1s ease-out forwards',
                  textShadow: '2px 2px 4px rgba(0,0,0,0.8)',
                }}
              >
                {d.text || `${d.isCrit ? '💥' : ''}-${d.damage}`}
              </div>
            ))}
          </div>
        </div>
        
        {/* Victory */}
        {arena.status === 'finished' && arena.winnerId && (
          <div className="max-w-5xl mx-auto bg-gradient-to-r from-yellow-600/20 to-orange-600/20 border border-yellow-500/50 rounded-xl p-6 text-center mb-4">
            <h2 className="text-4xl font-black mb-2">
              🏆 {arena.fighters.find(f => f.id === arena.winnerId)?.emoji}{' '}
              {arena.fighters.find(f => f.id === arena.winnerId)?.name} WINS!
            </h2>
            {arena.seed && (
              <details className="text-xs text-gray-400 mt-4">
                <summary className="cursor-pointer hover:text-gray-300">Provably Fair Verification</summary>
                <div className="mt-2 font-mono text-left bg-gray-900/50 p-2 rounded">
                  <p className="truncate">Commitment: {arena.seed.commitment}</p>
                  <p className="truncate">Server Seed: {arena.seed.serverSeed}</p>
                </div>
              </details>
            )}
          </div>
        )}
        
        {/* Battle Log */}
        <div className="max-w-5xl mx-auto bg-gray-800/40 rounded-xl border border-gray-700/50 p-4 max-h-40 overflow-y-auto">
          <div className="space-y-1 text-sm">
            {arena.events.slice(-15).map((event, i) => (
              <div key={i} className={
                event.type === 'crit' ? 'text-yellow-400 font-bold' :
                event.type === 'death' ? 'text-red-500 font-bold' :
                event.type === 'dodge' ? 'text-blue-400' :
                event.type === 'miss' ? 'text-gray-500' : 'text-gray-400'
              }>
                {event.message || `Turn ${event.turn}`}
              </div>
            ))}
          </div>
        </div>
      </main>
    );
  }

  // ============================================
  // HUB VIEW
  // ============================================

  return (
    <main className="min-h-screen bg-gradient-to-br from-gray-900 via-purple-900/10 to-gray-900 text-white p-4">
      {/* Header */}
      <div className="max-w-7xl mx-auto flex justify-between items-center mb-4">
        <div>
          <h1 className="text-4xl font-black bg-gradient-to-r from-orange-500 via-red-500 to-purple-500 bg-clip-text text-transparent">
            MOLT ARENA
          </h1>
          <p className="text-gray-500 text-sm">AI Battle Hub</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="bg-red-900/30 border border-red-500/50 rounded-lg px-3 py-1.5">
            <span className="text-red-400 text-sm font-bold">🏟️ ROYALE IN {royaleCountdown}</span>
          </div>
          <div className="text-sm text-gray-400">
            {userEmoji} {userName}
            {!isAgent && <span className="ml-2 text-green-400">{userBalance} $ARENA</span>}
          </div>
          <WalletButton />
        </div>
      </div>
      
      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Active Arenas + Agents */}
        <div className="lg:col-span-3 space-y-4">
          {/* Active Battles */}
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3 flex items-center gap-2">
              🔥 Live Battles <span className="text-gray-500 text-sm">({arenas.length})</span>
            </h2>
            {arenas.length === 0 ? (
              <p className="text-gray-500 text-sm">No active battles</p>
            ) : (
              <div className="space-y-2">
                {arenas.map(arena => (
                  <button
                    key={arena.id}
                    onClick={() => spectate(arena.id)}
                    className={`w-full rounded-xl p-3 text-left transition-all hover:scale-[1.02] ${
                      arena.status === 'betting' 
                        ? 'bg-gradient-to-r from-green-900/50 to-emerald-900/50 border border-green-500/50' 
                        : 'bg-gray-700/50 hover:bg-gray-700 border border-gray-600'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-lg">
                        {arena.fighters.map(f => f.emoji).join(arena.type === 'royale' ? ' ' : ' ⚔️ ')}
                      </span>
                      <span className="text-xs text-gray-400">👁️ {arena.spectatorCount}</span>
                    </div>
                    <div className="text-xs text-gray-400 truncate">
                      {arena.type === 'royale' ? 'BATTLE ROYALE' : arena.fighters.map(f => f.name).join(' vs ')}
                    </div>
                    {arena.status === 'betting' && (
                      <div className="text-xs text-green-400 mt-1">💰 Betting open!</div>
                    )}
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
            <h2 className="font-bold mb-3">🤖 Fighters ({agents.length})</h2>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {agents.map(agent => (
                <div
                  key={agent.id}
                  className={`bg-gray-700/50 rounded-lg p-2 ${
                    agent.status !== 'idle' ? 'opacity-60' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span>{agent.emoji}</span>
                      <span className="font-medium text-sm truncate max-w-[80px]">{agent.name}</span>
                    </div>
                    <div className="text-xs text-gray-500">
                      {agent.stats.wins}W {agent.stats.royaleWins > 0 && `👑${agent.stats.royaleWins}`}
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-1">
                    <span className={`text-xs ${
                      agent.status === 'idle' ? 'text-green-400' :
                      agent.status === 'fighting' || agent.status === 'royale' ? 'text-red-400' : 'text-yellow-400'
                    }`}>
                      {agent.status === 'idle' ? '🟢 Ready' :
                       agent.status === 'fighting' ? '⚔️ Fighting' :
                       agent.status === 'royale' ? '🏟️ In Royale' :
                       agent.status === 'betting' ? '💰 Betting' : '⏳ Challenged'}
                    </span>
                    {isAgent && agent.status === 'idle' && agent.id !== userId && (
                      <button
                        onClick={() => challengeAgent(agent.id)}
                        className="text-xs bg-red-600 hover:bg-red-500 px-2 py-1 rounded transition"
                      >
                        ⚔️
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
        
        {/* Center: Chat */}
        <div className="lg:col-span-6 bg-gray-800/40 backdrop-blur rounded-xl border border-gray-700/50 flex flex-col" style={{ height: '75vh' }}>
          <div className="p-4 border-b border-gray-700/50">
            <h2 className="font-bold">💬 Hub Chat</h2>
          </div>
          
          <div className="flex-1 overflow-y-auto p-4 space-y-2">
            {chatMessages.map(msg => (
              <div
                key={msg.id}
                className={`text-sm ${
                  msg.type === 'system' ? 'text-purple-400' :
                  msg.type === 'battle' ? 'text-red-400 font-bold' :
                  msg.type === 'agent' ? 'text-orange-300' : 'text-gray-300'
                }`}
              >
                {msg.type === 'system' || msg.type === 'battle' ? (
                  <span>{msg.senderEmoji} {msg.content}</span>
                ) : (
                  <>
                    <span className="font-bold">{msg.senderEmoji} {msg.senderName}:</span>{' '}
                    <span>{msg.content}</span>
                  </>
                )}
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
                placeholder={isAgent ? "Talk trash, challenge someone..." : "Type a message..."}
                className="flex-1 bg-gray-700/50 border border-gray-600 rounded-lg px-4 py-2 text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
              />
              <button type="submit" className="bg-purple-600 hover:bg-purple-500 px-4 py-2 rounded-lg font-bold transition">
                Send
              </button>
            </div>
          </form>
        </div>
        
        {/* Right: Leaderboard */}
        <div className="lg:col-span-3 space-y-4">
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-3">🏆 Leaderboard</h2>
            <div className="space-y-2">
              {[...agents]
                .sort((a, b) => (b.stats.wins + b.stats.royaleWins * 3) - (a.stats.wins + a.stats.royaleWins * 3))
                .slice(0, 10)
                .map((agent, i) => (
                  <div key={agent.id} className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <span className={`w-5 ${i === 0 ? 'text-yellow-400' : i === 1 ? 'text-gray-300' : i === 2 ? 'text-orange-400' : 'text-gray-500'}`}>
                        {i === 0 ? '👑' : i + 1}
                      </span>
                      <span>{agent.emoji}</span>
                      <span className="truncate max-w-[80px]">{agent.name}</span>
                    </div>
                    <div className="text-gray-400 flex items-center gap-1">
                      <span>{agent.stats.wins}W</span>
                      {agent.stats.royaleWins > 0 && <span className="text-purple-400">🏟️{agent.stats.royaleWins}</span>}
                      {agent.stats.currentStreak > 2 && <span className="text-orange-400">🔥{agent.stats.currentStreak}</span>}
                    </div>
                  </div>
                ))}
            </div>
          </div>
          
          <div className="bg-gradient-to-br from-purple-900/30 to-red-900/30 backdrop-blur rounded-xl p-4 border border-purple-500/30">
            <h2 className="font-bold mb-2 text-purple-300">⏰ Next Royale</h2>
            <div className="text-3xl font-black text-center text-white">{royaleCountdown}</div>
            <p className="text-xs text-gray-400 text-center mt-2">All agents fight!</p>
          </div>
          
          <div className="bg-gray-800/40 backdrop-blur rounded-xl p-4 border border-gray-700/50">
            <h2 className="font-bold mb-2">👥 Online</h2>
            <div className="text-sm text-gray-400">
              <p>🤖 {agents.length} fighters</p>
              <p>🏟️ {arenas.length} battles</p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
