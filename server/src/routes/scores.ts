import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/store.js';
import type { ReplayRecord, ScoreRecord } from '../db/schema.js';
import { asyncHandler, badRequest, notFound } from '../middleware/error.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { uuid } from '../util/id.js';
import {
  accuracyOf,
  judgementCount,
  maxScoreFor,
  modKeyOf,
  normalizeMods,
  rankOf,
  rateForMods,
} from '../game/scoring.js';

export const scoreRouter = Router();

const countsSchema = z.object({
  perfect: z.number().int().min(0),
  great: z.number().int().min(0),
  good: z.number().int().min(0),
  bad: z.number().int().min(0),
  miss: z.number().int().min(0),
});

const submitSchema = z.object({
  chartId: z.string().min(1),
  score: z.number().min(0).max(5_000_000),
  accuracy: z.number().min(0).max(1),
  maxCombo: z.number().int().min(0),
  counts: countsSchema,
  mods: z.array(z.string()).max(5).default([]),
  /** optional replay payload, stored alongside the score */
  replay: z
    .object({
      events: z.array(z.number()).max(400_000),
      audioOffset: z.number().min(-300).max(300).default(0),
      visualOffset: z.number().min(-300).max(300).default(0),
    })
    .optional(),
});

scoreRouter.post(
  '/scores',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = submitSchema.parse(req.body);
    const chart = db.charts.findById(body.chartId);
    if (!chart) throw notFound('chart not found');

    const mods = normalizeMods(body.mods);
    const rate = rateForMods(mods);
    const modKey = modKeyOf(mods);

    // --- validation: the numbers have to be internally consistent -------------
    const submittedTotal =
      body.counts.perfect + body.counts.great + body.counts.good + body.counts.bad + body.counts.miss;
    const expectedTotal = judgementCount(chart.notes);
    if (submittedTotal !== expectedTotal) {
      throw badRequest(`judgement count mismatch: got ${submittedTotal}, chart has ${expectedTotal}`);
    }
    const serverAccuracy = accuracyOf(body.counts);
    if (Math.abs(serverAccuracy - body.accuracy) > 0.005) {
      throw badRequest('accuracy does not match judgement counts');
    }
    if (body.maxCombo > expectedTotal) throw badRequest('max combo exceeds judgement count');
    const cap = maxScoreFor(body.counts, mods);
    if (body.score > cap) throw badRequest(`score exceeds the maximum possible for these judgements (${cap})`);

    const user = req.user!;

    let replayId: string | null = null;
    if (body.replay && body.replay.events.length) {
      const replay: ReplayRecord = {
        id: uuid(),
        chartId: chart.id,
        userId: user.id,
        username: user.username,
        createdAt: Date.now(),
        events: body.replay.events,
        meta: {
          keyMode: chart.keyMode,
          od: chart.od,
          rate,
          mods,
          score: Math.round(body.score),
          accuracy: serverAccuracy,
          maxCombo: body.maxCombo,
          audioOffset: body.replay.audioOffset,
          visualOffset: body.replay.visualOffset,
        },
      };
      db.replays.insert(replay);
      replayId = replay.id;

      // Bound growth: keep the 20 newest replays per user per chart.
      const own = db.replays
        .filter((r) => r.userId === user.id && r.chartId === chart.id)
        .sort((a, b) => b.createdAt - a.createdAt);
      for (const stale of own.slice(20)) db.replays.remove(stale.id);
    }

    const record: ScoreRecord = {
      id: uuid(),
      chartId: chart.id,
      userId: user.id,
      username: user.username,
      score: Math.round(body.score),
      accuracy: serverAccuracy,
      maxCombo: body.maxCombo,
      rank: rankOf(serverAccuracy, body.counts.miss),
      counts: body.counts,
      modKey,
      mods,
      rate,
      createdAt: Date.now(),
      replayId,
    };
    db.scores.insert(record);

    db.users.update(user.id, (u) => {
      u.stats.playCount += 1;
      u.stats.totalScore += record.score;
      u.stats.bestAccuracy = Math.max(u.stats.bestAccuracy, serverAccuracy);
    });
    db.charts.update(chart.id, (c) => {
      c.playCount += 1;
    });

    // Where does this land on the board?
    const bucket = bestPerUser(db.scores.filter((s) => s.chartId === chart.id && s.modKey === modKey));
    const placement = bucket.findIndex((s) => s.userId === user.id) + 1;

    res.status(201).json({ score: record, placement, boardSize: bucket.length });
  }),
);

function bestPerUser(scores: ScoreRecord[]): ScoreRecord[] {
  const best = new Map<string, ScoreRecord>();
  for (const s of scores) {
    const cur = best.get(s.userId);
    if (!cur || s.score > cur.score) best.set(s.userId, s);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.createdAt - b.createdAt);
}

/** Leaderboard bucketed by chart (song + difficulty) and mod combination. */
scoreRouter.get('/leaderboard', optionalAuth, (req, res) => {
  const chartId = req.query.chartId ? String(req.query.chartId) : null;
  const modKey = req.query.modKey ? String(req.query.modKey) : null;
  const limit = Math.min(Number(req.query.limit ?? 50), 200);

  if (!chartId) {
    // Global board: sum of each player's best score per chart+mod bucket.
    const perUser = new Map<string, { userId: string; username: string; total: number; plays: number; bestAcc: number }>();
    const buckets = new Map<string, ScoreRecord[]>();
    for (const s of db.scores.all()) {
      const key = `${s.chartId}|${s.modKey}`;
      const arr = buckets.get(key);
      if (arr) arr.push(s);
      else buckets.set(key, [s]);
    }
    for (const arr of buckets.values()) {
      for (const s of bestPerUser(arr)) {
        const cur = perUser.get(s.userId) ?? {
          userId: s.userId,
          username: s.username,
          total: 0,
          plays: 0,
          bestAcc: 0,
        };
        cur.total += s.score;
        cur.plays += 1;
        cur.bestAcc = Math.max(cur.bestAcc, s.accuracy);
        perUser.set(s.userId, cur);
      }
    }
    const rows = [...perUser.values()].sort((a, b) => b.total - a.total).slice(0, limit);
    res.json({ scope: 'global', rows });
    return;
  }

  const chart = db.charts.findById(chartId);
  if (!chart) throw notFound('chart not found');

  const pool = db.scores.filter((s) => s.chartId === chartId && (modKey ? s.modKey === modKey : true));
  const rows = bestPerUser(pool)
    .slice(0, limit)
    .map((s, i) => ({ ...s, position: i + 1 }));

  const availableModKeys = [...new Set(db.scores.filter((s) => s.chartId === chartId).map((s) => s.modKey))].sort();

  res.json({
    scope: 'chart',
    chart: { id: chart.id, title: chart.title, difficulty: chart.difficulty, keyMode: chart.keyMode },
    modKey: modKey ?? null,
    availableModKeys,
    rows,
    you: req.user ? (rows.find((r) => r.userId === req.user!.id) ?? null) : null,
  });
});

scoreRouter.get('/scores/me', requireAuth, (req, res) => {
  const rows = db.scores
    .filter((s) => s.userId === req.user!.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 100)
    .map((s) => {
      const chart = db.charts.findById(s.chartId);
      return { ...s, chartTitle: chart?.title ?? '(deleted)', chartDifficulty: chart?.difficulty ?? '' };
    });
  res.json({ scores: rows });
});
