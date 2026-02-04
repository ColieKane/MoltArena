import { Router, Request, Response } from 'express';
import { 
  createMatch, 
  getMatch, 
  getAllMatches, 
  getActiveMatches,
  joinMatch,
  startMatch,
  runAutoBattle
} from '../game/engine.js';

export const matchRouter = Router();

// Create a new match
matchRouter.post('/create', (req: Request, res: Response) => {
  const { gridSize, maxAgents } = req.body;
  const match = createMatch({ gridSize, maxAgents });
  res.json({ success: true, match });
});

// Get match by ID
matchRouter.get('/:id', (req: Request, res: Response) => {
  const match = getMatch(req.params.id);
  
  if (!match) {
    res.status(404).json({ error: 'Match not found' });
    return;
  }
  
  res.json({ match });
});

// List all matches
matchRouter.get('/', (req: Request, res: Response) => {
  const { active } = req.query;
  const matches = active === 'true' ? getActiveMatches() : getAllMatches();
  res.json({ matches });
});

// Join a match
matchRouter.post('/:id/join', (req: Request, res: Response) => {
  const { agentId } = req.body;
  
  if (!agentId) {
    res.status(400).json({ error: 'agentId is required' });
    return;
  }
  
  const result = joinMatch(req.params.id, agentId);
  
  if (!result.success) {
    res.status(400).json({ error: result.error });
    return;
  }
  
  const match = getMatch(req.params.id);
  res.json({ success: true, match });
});

// Start a match
matchRouter.post('/:id/start', (req: Request, res: Response) => {
  const result = startMatch(req.params.id);
  
  if (!result.success) {
    res.status(400).json({ error: result.error });
    return;
  }
  
  const match = getMatch(req.params.id);
  res.json({ success: true, match });
});

// Run auto-battle (for testing/demo)
matchRouter.post('/:id/auto-battle', (req: Request, res: Response) => {
  const result = runAutoBattle(req.params.id);
  
  if (!result.success) {
    res.status(400).json({ error: result.error });
    return;
  }
  
  const match = getMatch(req.params.id);
  res.json({ success: true, match });
});
