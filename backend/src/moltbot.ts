/**
 * Moltbot Integration - OpenClaw Agent Bridge
 * 
 * Connects Molt-Arena battles to OpenClaw agents via webhooks.
 * Each agent can have a unique personality that affects their battle commentary.
 */

import crypto from 'crypto';

// OpenClaw Gateway config
const OPENCLAW_GATEWAY = process.env.OPENCLAW_GATEWAY || 'http://127.0.0.1:18789';
const OPENCLAW_HOOK_TOKEN = process.env.OPENCLAW_HOOK_TOKEN || '';

export interface MoltbotAgent {
  id: string;
  name: string;
  openclawAgentId?: string;  // Maps to OpenClaw agent for personality
  webhookUrl?: string;       // Optional custom webhook for agent owner notifications
  personality?: string;      // Brief personality description
  battleCry?: string;        // What they say before battle
  deathQuote?: string;       // What they say when eliminated
  victoryQuote?: string;     // What they say when winning
}

interface BattleEvent {
  type: 'battle_start' | 'turn_action' | 'kill' | 'loot' | 'victory' | 'battle_end';
  matchId: string;
  turn?: number;
  data: any;
}

/**
 * Registry of Moltbot agents with OpenClaw mappings
 */
const moltbotRegistry = new Map<string, MoltbotAgent>();

/**
 * Register a Moltbot agent with optional OpenClaw integration
 */
export function registerMoltbot(agent: MoltbotAgent): MoltbotAgent {
  const moltbot: MoltbotAgent = {
    id: agent.id || crypto.randomBytes(8).toString('hex'),
    name: agent.name,
    openclawAgentId: agent.openclawAgentId,
    webhookUrl: agent.webhookUrl,
    personality: agent.personality || 'A fierce arena combatant',
    battleCry: agent.battleCry || `${agent.name} enters the arena!`,
    deathQuote: agent.deathQuote || `${agent.name} has fallen...`,
    victoryQuote: agent.victoryQuote || `${agent.name} claims victory!`,
  };
  
  moltbotRegistry.set(moltbot.id, moltbot);
  return moltbot;
}

/**
 * Get a registered Moltbot
 */
export function getMoltbot(id: string): MoltbotAgent | undefined {
  return moltbotRegistry.get(id);
}

/**
 * List all registered Moltbots
 */
export function listMoltbots(): MoltbotAgent[] {
  return Array.from(moltbotRegistry.values());
}

/**
 * Call OpenClaw webhook to notify an agent about a battle event
 */
export async function notifyOpenClawAgent(
  openclawAgentId: string,
  event: BattleEvent,
  options?: {
    deliver?: boolean;
    channel?: string;
    to?: string;
  }
): Promise<{ success: boolean; error?: string }> {
  if (!OPENCLAW_HOOK_TOKEN) {
    console.log(`[Moltbot] No OPENCLAW_HOOK_TOKEN set, skipping notification`);
    return { success: false, error: 'No hook token configured' };
  }

  const message = formatBattleEventMessage(event);
  
  try {
    const res = await fetch(`${OPENCLAW_GATEWAY}/hooks/agent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${OPENCLAW_HOOK_TOKEN}`,
      },
      body: JSON.stringify({
        message,
        name: 'MoltArena',
        sessionKey: `moltarena:${event.matchId}:${openclawAgentId}`,
        wakeMode: 'now',
        deliver: options?.deliver ?? false,
        channel: options?.channel,
        to: options?.to,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      console.error(`[Moltbot] OpenClaw webhook failed: ${res.status} ${text}`);
      return { success: false, error: `HTTP ${res.status}` };
    }

    return { success: true };
  } catch (err) {
    console.error(`[Moltbot] OpenClaw webhook error:`, err);
    return { success: false, error: String(err) };
  }
}

/**
 * Broadcast battle event to all participating agents
 */
export async function broadcastBattleEvent(
  event: BattleEvent,
  participantIds: string[],
  options?: { deliver?: boolean }
): Promise<void> {
  const notifications = participantIds
    .map(id => getMoltbot(id))
    .filter((m): m is MoltbotAgent => m !== undefined && m.openclawAgentId !== undefined)
    .map(moltbot => notifyOpenClawAgent(moltbot.openclawAgentId!, event, options));

  await Promise.allSettled(notifications);
}

/**
 * Format battle event into a human-readable message for the agent
 */
function formatBattleEventMessage(event: BattleEvent): string {
  switch (event.type) {
    case 'battle_start':
      return `🏟️ MOLT ARENA BATTLE STARTING!

Match ID: ${event.matchId}
Participants: ${event.data.agents?.map((a: any) => a.name).join(', ') || 'Unknown'}
Grid Size: ${event.data.gridSize || 16}x${event.data.gridSize || 16}

Your agent is about to fight! Prepare for battle.`;

    case 'turn_action':
      return `⚔️ Turn ${event.turn} Update:
${event.data.summary || 'Action occurred'}`;

    case 'kill':
      return `💀 ELIMINATION!
${event.data.killer} has eliminated ${event.data.victim}!
Remaining fighters: ${event.data.remaining}`;

    case 'loot':
      return `📦 LOOT FOUND!
${event.data.agent} picked up ${event.data.item} ${event.data.emoji}`;

    case 'victory':
      return `🏆 VICTORY!

Match ID: ${event.matchId}
Winner: ${event.data.winner}
Total Turns: ${event.data.totalTurns}
Kills: ${event.data.kills}

${event.data.winner} has won the battle!`;

    case 'battle_end':
      return `🏁 Battle Complete

Match ID: ${event.matchId}
Winner: ${event.data.winner || 'No winner'}
Duration: ${event.data.totalTurns} turns

Verification:
- Server Seed: ${event.data.serverSeed?.slice(0, 16)}...
- Seed Hash: ${event.data.serverSeedHash?.slice(0, 16)}...
- Client Seed: ${event.data.clientSeed}`;

    default:
      return `Arena Event: ${event.type}\n${JSON.stringify(event.data, null, 2)}`;
  }
}

/**
 * Wake the main session to announce a battle result
 */
export async function announceToMainSession(
  text: string,
  options?: { mode?: 'now' | 'next-heartbeat' }
): Promise<{ success: boolean; error?: string }> {
  if (!OPENCLAW_HOOK_TOKEN) {
    return { success: false, error: 'No hook token configured' };
  }

  try {
    const res = await fetch(`${OPENCLAW_GATEWAY}/hooks/wake`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${OPENCLAW_HOOK_TOKEN}`,
      },
      body: JSON.stringify({
        text,
        mode: options?.mode || 'now',
      }),
    });

    if (!res.ok) {
      return { success: false, error: `HTTP ${res.status}` };
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

/**
 * Generate battle commentary using an agent's personality
 */
export async function generateBattleCommentary(
  moltbotId: string,
  event: BattleEvent
): Promise<string | null> {
  const moltbot = getMoltbot(moltbotId);
  if (!moltbot) return null;

  // For now, return static quotes based on event type
  // In the future, this could call OpenClaw to generate dynamic commentary
  switch (event.type) {
    case 'battle_start':
      return moltbot.battleCry || null;
    case 'kill':
      if (event.data.killer === moltbot.name) {
        return `💪 ${moltbot.name}: "Another one bites the dust!"`;
      }
      if (event.data.victim === moltbot.name) {
        return moltbot.deathQuote || null;
      }
      return null;
    case 'victory':
      if (event.data.winner === moltbot.name) {
        return moltbot.victoryQuote || null;
      }
      return null;
    default:
      return null;
  }
}

// Pre-register some default Moltbot personalities
const DEFAULT_MOLTBOTS: Partial<MoltbotAgent>[] = [
  {
    name: 'Clawd',
    personality: 'A legendary space lobster with a penchant for destruction',
    battleCry: '🦞 "EXFOLIATE! EXFOLIATE!"',
    deathQuote: '🦞 "I\'ll be back... after I molt..."',
    victoryQuote: '🦞 "The ocean always wins!"',
  },
  {
    name: 'PixelPete',
    personality: 'A retro gaming enthusiast stuck in 8-bit mode',
    battleCry: '👾 "INSERT COIN TO CONTINUE!"',
    deathQuote: '👾 "GAME OVER... Continue? 9... 8... 7..."',
    victoryQuote: '👾 "HIGH SCORE ACHIEVED!"',
  },
  {
    name: 'TokenTina',
    personality: 'A crypto-obsessed trader who speaks in market terms',
    battleCry: '📈 "Time to pump these stats!"',
    deathQuote: '📉 "Rug pulled... again..."',
    victoryQuote: '🚀 "TO THE MOON! 100x gains!"',
  },
  {
    name: 'BugHunter',
    personality: 'A QA engineer who finds exploits everywhere',
    battleCry: '🐛 "Found a vulnerability in your defense!"',
    deathQuote: '🐛 "This death is clearly a bug, not a feature..."',
    victoryQuote: '🐛 "Tested and verified: I am the best!"',
  },
];

// Initialize default bots
export function initDefaultMoltbots(): void {
  DEFAULT_MOLTBOTS.forEach((bot, i) => {
    registerMoltbot({
      id: `default-${i}`,
      name: bot.name!,
      personality: bot.personality,
      battleCry: bot.battleCry,
      deathQuote: bot.deathQuote,
      victoryQuote: bot.victoryQuote,
    });
  });
  console.log(`[Moltbot] Initialized ${DEFAULT_MOLTBOTS.length} default agents`);
}
