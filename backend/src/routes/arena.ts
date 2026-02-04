import { Router, Request, Response } from 'express';
import { getMatch, submitAction, processTurn } from '../game/engine.js';
import type { Action } from '../types/index.js';

export const arenaRouter = Router();

// Submit an action for an agent
arenaRouter.post('/action', (req: Request, res: Response) => {
  const { matchId, agentId, action, direction } = req.body;
  
  if (!matchId || !agentId || !action) {
    res.status(400).json({ error: 'matchId, agentId, and action are required' });
    return;
  }
  
  const result = submitAction(matchId, agentId, action, direction);
  
  if (!result.success) {
    res.status(400).json({ error: result.error });
    return;
  }
  
  res.json({ success: true, action: result.action });
});

// Process a turn (batch of actions)
arenaRouter.post('/turn', (req: Request, res: Response) => {
  const { matchId, actions } = req.body;
  
  if (!matchId || !actions) {
    res.status(400).json({ error: 'matchId and actions are required' });
    return;
  }
  
  const result = processTurn(matchId, actions as Action[]);
  
  if (!result.success) {
    res.status(400).json({ error: 'Failed to process turn' });
    return;
  }
  
  const match = getMatch(matchId);
  res.json({ 
    success: true, 
    turn: result.turn, 
    winner: result.winner,
    match 
  });
});

// Get current grid state
arenaRouter.get('/state/:matchId', (req: Request, res: Response) => {
  const match = getMatch(req.params.matchId);
  
  if (!match) {
    res.status(404).json({ error: 'Match not found' });
    return;
  }
  
  const latestTurn = match.turns[match.turns.length - 1];
  
  res.json({
    matchId: match.id,
    status: match.status,
    gridState: latestTurn?.gridState,
    agents: match.agents.map(a => ({
      id: a.id,
      name: a.name,
      position: a.position,
      hp: a.hp,
      maxHp: a.maxHp,
      isAlive: a.isAlive,
    })),
    winner: match.winner,
    turnCount: match.turns.length,
  });
});
