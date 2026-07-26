import { Router } from 'express';
import { db } from '../db/store.js';
import { notFound } from '../middleware/error.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';

export const replayRouter = Router();

replayRouter.get('/replays', optionalAuth, (req, res) => {
  const chartId = req.query.chartId ? String(req.query.chartId) : null;
  const userId = req.query.userId ? String(req.query.userId) : null;
  const rows = db.replays
    .filter((r) => (chartId ? r.chartId === chartId : true) && (userId ? r.userId === userId : true))
    .sort((a, b) => b.meta.score - a.meta.score)
    .slice(0, 50)
    .map((r) => ({ id: r.id, chartId: r.chartId, username: r.username, createdAt: r.createdAt, meta: r.meta }));
  res.json({ replays: rows });
});

replayRouter.get('/replays/:id', (req, res) => {
  const replay = db.replays.findById(req.params.id);
  if (!replay) throw notFound('replay not found');
  res.json({ replay });
});

replayRouter.delete('/replays/:id', requireAuth, (req, res) => {
  const replay = db.replays.findById(req.params.id);
  if (!replay) throw notFound('replay not found');
  if (replay.userId !== req.user!.id) {
    res.status(403).json({ error: 'not your replay' });
    return;
  }
  db.scores.filter((s) => s.replayId === replay.id).forEach((s) => db.scores.update(s.id, (x) => (x.replayId = null)));
  db.replays.remove(replay.id);
  res.json({ ok: true });
});
