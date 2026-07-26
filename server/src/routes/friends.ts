import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/store.js';
import type { Friendship } from '../db/schema.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { uuid } from '../util/id.js';
import { isOnline } from '../realtime/presence.js';

export const friendRouter = Router();

function shape(f: Friendship, meId: string) {
  const otherId = f.fromId === meId ? f.toId : f.fromId;
  const other = db.users.findById(otherId);
  return {
    id: f.id,
    status: f.status,
    direction: f.fromId === meId ? 'outgoing' : 'incoming',
    createdAt: f.createdAt,
    user: other
      ? { id: other.id, username: other.username, stats: other.stats, online: isOnline(other.id) }
      : { id: otherId, username: '(deleted)', stats: null, online: false },
  };
}

friendRouter.get('/friends', requireAuth, (req, res) => {
  const me = req.user!.id;
  const all = db.friendships.filter((f) => f.fromId === me || f.toId === me).map((f) => shape(f, me));
  res.json({
    friends: all.filter((f) => f.status === 'accepted'),
    incoming: all.filter((f) => f.status === 'pending' && f.direction === 'incoming'),
    outgoing: all.filter((f) => f.status === 'pending' && f.direction === 'outgoing'),
  });
});

friendRouter.post(
  '/friends/request',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { username } = z.object({ username: z.string().trim().min(1) }).parse(req.body);
    const me = req.user!;
    const target = db.users.findOne((u) => u.usernameLower === username.toLowerCase());
    if (!target) throw notFound('no such user');
    if (target.id === me.id) throw badRequest('you cannot befriend yourself');

    const existing = db.friendships.findOne(
      (f) =>
        (f.fromId === me.id && f.toId === target.id) || (f.fromId === target.id && f.toId === me.id),
    );
    if (existing) {
      if (existing.status === 'accepted') throw badRequest('already friends');
      if (existing.fromId === target.id) {
        // They asked first — accept instead of creating a duplicate.
        db.friendships.update(existing.id, (f) => {
          f.status = 'accepted';
          f.updatedAt = Date.now();
        });
        res.json({ friendship: shape(db.friendships.findById(existing.id)!, me.id) });
        return;
      }
      throw badRequest('request already pending');
    }

    const f: Friendship = {
      id: uuid(),
      fromId: me.id,
      toId: target.id,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    db.friendships.insert(f);
    res.status(201).json({ friendship: shape(f, me.id) });
  }),
);

friendRouter.post(
  '/friends/:id/respond',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { accept } = z.object({ accept: z.boolean() }).parse(req.body);
    const f = db.friendships.findById(req.params.id);
    if (!f) throw notFound('request not found');
    if (f.toId !== req.user!.id) throw forbidden('only the addressee can respond');
    if (f.status !== 'pending') throw badRequest('request is not pending');

    if (accept) {
      db.friendships.update(f.id, (x) => {
        x.status = 'accepted';
        x.updatedAt = Date.now();
      });
      res.json({ friendship: shape(db.friendships.findById(f.id)!, req.user!.id) });
    } else {
      db.friendships.remove(f.id);
      res.json({ ok: true, removed: true });
    }
  }),
);

friendRouter.delete('/friends/:id', requireAuth, (req, res) => {
  const f = db.friendships.findById(req.params.id);
  if (!f) throw notFound('friendship not found');
  if (f.fromId !== req.user!.id && f.toId !== req.user!.id) throw forbidden('not yours');
  db.friendships.remove(f.id);
  res.json({ ok: true });
});
