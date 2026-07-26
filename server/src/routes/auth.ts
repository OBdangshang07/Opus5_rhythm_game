import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db } from '../db/store.js';
import { DEFAULT_USER_CONFIG, type User, type UserConfig } from '../db/schema.js';
import { asyncHandler, badRequest, conflict } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { signToken } from '../util/jwt.js';
import { uuid } from '../util/id.js';

export const authRouter = Router();

const credentials = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'username must be at least 3 characters')
    .max(20, 'username must be at most 20 characters')
    .regex(/^[A-Za-z0-9_\-.]+$/, 'username may only contain letters, digits, _ - .'),
  password: z.string().min(6, 'password must be at least 6 characters').max(128),
});

const offset = z.number().min(-300).max(300);

const configSchema = z.object({
  audioOffset: offset.optional(),
  visualOffset: offset.optional(),
  scrollSpeed: z.number().min(0.25).max(6).optional(),
  keybinds: z.record(z.string(), z.array(z.string()).max(8)).optional(),
  volume: z
    .object({
      master: z.number().min(0).max(1),
      music: z.number().min(0).max(1),
      hitsound: z.number().min(0).max(1),
    })
    .partial()
    .optional(),
  gfx: z
    .object({
      bloom: z.boolean(),
      chromatic: z.boolean(),
      particles: z.number().min(0).max(2),
      shake: z.boolean(),
      perspective: z.number().min(0).max(1),
    })
    .partial()
    .optional(),
});

export function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    createdAt: u.createdAt,
    config: u.config,
    stats: u.stats,
  };
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { username, password } = credentials.parse(req.body);
    const lower = username.toLowerCase();
    if (db.users.findOne((u) => u.usernameLower === lower)) {
      throw conflict('username already taken');
    }
    const user: User = {
      id: uuid(),
      username,
      usernameLower: lower,
      passwordHash: await bcrypt.hash(password, 10),
      createdAt: Date.now(),
      config: structuredClone(DEFAULT_USER_CONFIG),
      stats: { playCount: 0, totalScore: 0, bestAccuracy: 0 },
    };
    db.users.insert(user);
    res.status(201).json({ token: signToken({ sub: user.id, username: user.username }), user: publicUser(user) });
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = credentials.parse(req.body);
    const user = db.users.findOne((u) => u.usernameLower === username.toLowerCase());
    // Constant-ish work either way so a missing user isn't obviously faster.
    const hash = user?.passwordHash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
    const ok = await bcrypt.compare(password, hash);
    if (!user || !ok) throw badRequest('incorrect username or password');
    res.json({ token: signToken({ sub: user.id, username: user.username }), user: publicUser(user) });
  }),
);

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user!) });
});

/** Latency calibration + gameplay preferences live here. */
authRouter.put(
  '/me/config',
  requireAuth,
  asyncHandler(async (req, res) => {
    const patch = configSchema.parse(req.body);
    const user = req.user!;
    const next: UserConfig = {
      ...user.config,
      ...patch,
      volume: { ...user.config.volume, ...(patch.volume ?? {}) },
      gfx: { ...user.config.gfx, ...(patch.gfx ?? {}) },
      keybinds: { ...user.config.keybinds, ...(patch.keybinds ?? {}) },
    };
    db.users.update(user.id, (u) => {
      u.config = next;
    });
    res.json({ config: next });
  }),
);

authRouter.get('/users/:id', (req, res) => {
  const user = db.users.findById(req.params.id);
  if (!user) {
    res.status(404).json({ error: 'user not found' });
    return;
  }
  res.json({ user: { id: user.id, username: user.username, createdAt: user.createdAt, stats: user.stats } });
});

authRouter.get('/users', (req, res) => {
  const q = String(req.query.q ?? '')
    .trim()
    .toLowerCase();
  const list = db.users
    .filter((u) => (q ? u.usernameLower.includes(q) : true))
    .slice(0, 25)
    .map((u) => ({ id: u.id, username: u.username, stats: u.stats }));
  res.json({ users: list });
});
