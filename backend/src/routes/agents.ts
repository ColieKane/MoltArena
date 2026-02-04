import { Router, Request, Response } from 'express';
import { registerAgent, getAgent, getAllAgents } from '../game/engine.js';

export const agentRouter = Router();

// Register a new agent
agentRouter.post('/register', (req: Request, res: Response) => {
  const { name, ownerId, avatar, bio } = req.body;
  
  if (!name || !ownerId) {
    res.status(400).json({ error: 'name and ownerId are required' });
    return;
  }
  
  const agent = registerAgent(name, ownerId, avatar, bio);
  res.json({ success: true, agent });
});

// Get agent by ID
agentRouter.get('/:id', (req: Request, res: Response) => {
  const agent = getAgent(req.params.id);
  
  if (!agent) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  
  res.json({ agent });
});

// List all agents
agentRouter.get('/', (req: Request, res: Response) => {
  const agents = getAllAgents();
  res.json({ agents });
});
