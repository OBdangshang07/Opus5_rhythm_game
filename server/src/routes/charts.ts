import path from 'node:path';
import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config, UPLOAD_DIR } from '../config.js';
import { db } from '../db/store.js';
import type { ChartDocument } from '../db/schema.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../middleware/error.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { uuid } from '../util/id.js';

export const chartRouter = Router();

/* ------------------------------ audio upload ------------------------------ */

const ALLOWED_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.mp3';
    cb(null, `${uuid()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: config.maxAudioBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      cb(new Error(`unsupported audio format "${ext}" (allowed: ${[...ALLOWED_EXT].join(', ')})`));
      return;
    }
    cb(null, true);
  },
});

chartRouter.post(
  '/charts/audio',
  requireAuth,
  upload.single('audio'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('no audio file received (field name must be "audio")');
    res.status(201).json({
      audioUrl: `/uploads/${req.file.filename}`,
      originalName: req.file.originalname,
      bytes: req.file.size,
    });
  }),
);

/* -------------------------------- chart CRUD ------------------------------- */

const noteSchema = z.object({
  t: z.number().min(0).max(60 * 60 * 1000),
  lane: z.number().int().min(0).max(7),
  type: z.enum(['tap', 'hold', 'slide']),
  d: z.number().min(0).max(60_000).optional(),
  toLane: z.number().int().min(0).max(7).optional(),
});

const chartBody = z.object({
  title: z.string().trim().min(1).max(120),
  artist: z.string().trim().max(120).default('Unknown'),
  difficulty: z.string().trim().max(40).default('Normal'),
  level: z.number().min(0).max(30).default(5),
  keyMode: z.union([z.literal(4), z.literal(6), z.literal(8)]),
  bpm: z.number().min(20).max(400),
  offset: z.number().min(-10_000).max(600_000).default(0),
  od: z.number().min(0).max(10).default(5),
  audioUrl: z.string().min(1).max(512),
  duration: z.number().min(0).max(60 * 60 * 1000).default(0),
  notes: z.array(noteSchema).max(20_000),
  source: z.enum(['builtin', 'user', 'auto']).default('user'),
  isPublic: z.boolean().default(true),
});

function sanitizeNotes(notes: z.infer<typeof noteSchema>[], keyMode: number) {
  return notes
    .filter((n) => n.lane < keyMode && (n.toLane === undefined || n.toLane < keyMode))
    .map((n) => ({
      t: Math.round(n.t * 1000) / 1000,
      lane: n.lane,
      type: n.type,
      ...(n.type === 'hold' ? { d: Math.max(30, n.d ?? 200) } : {}),
      ...(n.type === 'slide' ? { toLane: n.toLane ?? n.lane, d: Math.max(60, n.d ?? 140) } : {}),
    }))
    .sort((a, b) => a.t - b.t || a.lane - b.lane);
}

function summary(c: ChartDocument) {
  const { notes, ...rest } = c;
  return { ...rest, noteCount: notes.length };
}

chartRouter.get('/charts', optionalAuth, (req, res) => {
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const keyMode = req.query.keyMode ? Number(req.query.keyMode) : null;
  const source = req.query.source ? String(req.query.source) : null;
  const mine = req.query.mine === '1';
  const uid = req.user?.id ?? null;

  const list = db.charts
    .filter((c) => {
      if (!c.isPublic && c.ownerId !== uid) return false;
      if (mine && c.ownerId !== uid) return false;
      if (keyMode && c.keyMode !== keyMode) return false;
      if (source && c.source !== source) return false;
      if (q && !(`${c.title} ${c.artist} ${c.difficulty}`.toLowerCase().includes(q))) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.source === 'builtin' && b.source !== 'builtin') return -1;
      if (b.source === 'builtin' && a.source !== 'builtin') return 1;
      return b.updatedAt - a.updatedAt;
    })
    .map(summary);

  res.json({ charts: list });
});

chartRouter.get('/charts/:id', optionalAuth, (req, res) => {
  const chart = db.charts.findById(req.params.id);
  if (!chart) throw notFound('chart not found');
  if (!chart.isPublic && chart.ownerId !== (req.user?.id ?? null)) throw forbidden('chart is private');
  res.json({ chart });
});

chartRouter.post(
  '/charts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = chartBody.parse(req.body);
    const now = Date.now();
    const chart: ChartDocument = {
      id: uuid(),
      ownerId: req.user!.id,
      ...body,
      source: body.source === 'builtin' ? 'user' : body.source,
      notes: sanitizeNotes(body.notes, body.keyMode),
      createdAt: now,
      updatedAt: now,
      playCount: 0,
    };
    db.charts.insert(chart);
    res.status(201).json({ chart });
  }),
);

chartRouter.put(
  '/charts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const existing = db.charts.findById(req.params.id);
    if (!existing) throw notFound('chart not found');
    if (existing.ownerId !== req.user!.id) throw forbidden('you can only edit your own charts');
    const body = chartBody.parse(req.body);
    db.charts.update(existing.id, (c) => {
      Object.assign(c, body);
      c.source = body.source === 'builtin' ? 'user' : body.source;
      c.notes = sanitizeNotes(body.notes, body.keyMode);
      c.updatedAt = Date.now();
    });
    res.json({ chart: db.charts.findById(existing.id) });
  }),
);

chartRouter.delete(
  '/charts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const existing = db.charts.findById(req.params.id);
    if (!existing) throw notFound('chart not found');
    if (existing.ownerId !== req.user!.id) throw forbidden('you can only delete your own charts');

    db.scores.removeWhere((s) => s.chartId === existing.id);
    db.replays.removeWhere((r) => r.chartId === existing.id);
    db.charts.remove(existing.id);

    // Drop the uploaded asset when nothing else references it.
    if (existing.audioUrl.startsWith('/uploads/')) {
      const stillUsed = db.charts.findOne((c) => c.audioUrl === existing.audioUrl);
      if (!stillUsed) {
        const file = path.join(UPLOAD_DIR, path.basename(existing.audioUrl));
        fs.promises.unlink(file).catch(() => undefined);
      }
    }
    res.json({ ok: true });
  }),
);

chartRouter.post('/charts/:id/played', (req, res) => {
  db.charts.update(req.params.id, (c) => {
    c.playCount += 1;
  });
  res.json({ ok: true });
});
