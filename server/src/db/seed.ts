import { db } from './store.js';
import type { ChartDocument, ChartNote, KeyModeValue } from './schema.js';

/**
 * Built-in content.
 *
 * The demo tracks carry no binary assets: their `audioUrl` uses the `builtin:` scheme
 * and the client renders the audio offline with Web Audio (see client/src/core/audio/synth.ts).
 * BPM/bars here MUST match the client's BUILTIN_TRACKS table, or the charts drift off the beat.
 */
export const BUILTIN_TRACKS = [
  { id: 'builtin:first-steps', title: 'First Steps', artist: 'NeonBeat Audio Lab', bpm: 96, bars: 24 },
  { id: 'builtin:crystal-rain', title: 'Crystal Rain', artist: 'NeonBeat Audio Lab', bpm: 112, bars: 32 },
  { id: 'builtin:neon-pulse', title: 'Neon Pulse', artist: 'NeonBeat Audio Lab', bpm: 128, bars: 32 },
  { id: 'builtin:midnight-drive', title: 'Midnight Drive', artist: 'NeonBeat Audio Lab', bpm: 140, bars: 36 },
  { id: 'builtin:hyper-circuit', title: 'Hyper Circuit', artist: 'NeonBeat Audio Lab', bpm: 174, bars: 40 },
  { id: 'builtin:void-runner', title: 'Void Runner', artist: 'NeonBeat Audio Lab', bpm: 192, bars: 48 },
] as const;

/**
 * Difficulty tiers.
 *
 * `step` is the real difficulty dial, not `density`: a Beginner chart only ever places
 * notes on whole beats, so there is nothing to read between the kicks. Density then
 * decides how many of those slots get used.
 */
const TIERS = {
  beginner: { name: 'Beginner', level: 1, od: 2, step: 1, density: 0.95, hold: 0.1, slide: 0, chord: 0, dynamics: 0.2 },
  easy: { name: 'Easy', level: 2, od: 3, step: 0.5, density: 1.0, hold: 0.15, slide: 0, chord: 0.04, dynamics: 0.5 },
  normal: { name: 'Normal', level: 4, od: 4.5, step: 0.5, density: 1.5, hold: 0.14, slide: 0.04, chord: 0.18, dynamics: 0.8 },
  hard: { name: 'Hard', level: 7, od: 6, step: 0.25, density: 1.9, hold: 0.12, slide: 0.09, chord: 0.34, dynamics: 1 },
  insane: { name: 'Insane', level: 10, od: 8, step: 0.25, density: 2.7, hold: 0.1, slide: 0.13, chord: 0.5, dynamics: 1 },
  extra: { name: 'Extra', level: 13, od: 9, step: 0.25, density: 3.4, hold: 0.08, slide: 0.15, chord: 0.6, dynamics: 1 },
} as const;

type TierKey = keyof typeof TIERS;

/** Which charts each track ships with. Slower tracks carry the gentle tiers. */
const CHART_SETS: Record<string, { tier: TierKey; keyMode: KeyModeValue; level?: number }[]> = {
  'builtin:first-steps': [
    { tier: 'beginner', keyMode: 4 },
    { tier: 'easy', keyMode: 4 },
    { tier: 'normal', keyMode: 4, level: 3 },
  ],
  'builtin:crystal-rain': [
    { tier: 'beginner', keyMode: 4, level: 2 },
    { tier: 'easy', keyMode: 4, level: 3 },
    { tier: 'normal', keyMode: 4 },
    { tier: 'hard', keyMode: 6, level: 6 },
  ],
  'builtin:neon-pulse': [
    { tier: 'easy', keyMode: 4, level: 3 },
    { tier: 'normal', keyMode: 4 },
    { tier: 'hard', keyMode: 6 },
    { tier: 'insane', keyMode: 8 },
  ],
  'builtin:midnight-drive': [
    { tier: 'easy', keyMode: 4, level: 3 },
    { tier: 'normal', keyMode: 4, level: 5 },
    { tier: 'hard', keyMode: 6, level: 8 },
    { tier: 'insane', keyMode: 8, level: 11 },
  ],
  'builtin:hyper-circuit': [
    { tier: 'normal', keyMode: 4 },
    { tier: 'hard', keyMode: 6 },
    { tier: 'insane', keyMode: 8 },
  ],
  'builtin:void-runner': [
    { tier: 'hard', keyMode: 6, level: 9 },
    { tier: 'insane', keyMode: 8, level: 12 },
    { tier: 'extra', keyMode: 8 },
  ],
};

/** Deterministic PRNG so every install ships identical built-in charts. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface GenOptions {
  keyMode: KeyModeValue;
  /** smallest grid subdivision in beats — the primary difficulty dial */
  step: number;
  /** notes per beat, averaged */
  density: number;
  holdChance: number;
  slideChance: number;
  chordChance: number;
  /** 0 = flat throughout, 1 = full build-up / breakdown shaping */
  dynamics: number;
  seed: number;
}

function generatePattern(bpm: number, bars: number, opt: GenOptions): ChartNote[] {
  const rand = mulberry32(opt.seed);
  const beatMs = 60_000 / bpm;
  const totalBeats = bars * 4;
  const notes: ChartNote[] = [];
  const laneBusyUntil = new Array<number>(opt.keyMode).fill(-1);
  /**
   * Reservations may only ever be extended. Assigning would let a short note (notably a
   * slide's destination lane) shorten a long hold's block, after which a later tap could
   * be placed in a lane that is still being held — physically unplayable with one finger.
   */
  const reserve = (lane: number, until: number) => {
    if (until > laneBusyUntil[lane]) laneBusyUntil[lane] = until;
  };
  let lastLane = -1;

  const holdOptions = opt.step >= 1 ? [2, 3] : [1, 1.5, 2, 3];

  for (let beat = 4; beat < totalBeats - 2; beat += opt.step) {
    const t = beat * beatMs;
    const inBar = ((beat % 4) + 4) % 4;
    const isDownbeat = Math.abs(inBar) < 1e-6;
    const onBeat = Math.abs(inBar - Math.round(inBar)) < 1e-6;
    const onHalf = Math.abs(inBar * 2 - Math.round(inBar * 2)) < 1e-6;

    // Structural probability: downbeats almost always, then beats, then offbeats.
    let p: number;
    if (isDownbeat) p = 0.98;
    else if (onBeat) p = Math.min(0.95, opt.density * 0.7);
    else if (onHalf) p = Math.min(0.8, opt.density * 0.42);
    else p = Math.min(0.6, opt.density * 0.22);

    // Build-up / breakdown shape across the track, scaled by the tier's dynamics.
    const phase = beat / totalBeats;
    const intensity = 0.55 + 0.45 * Math.sin(phase * Math.PI * 3 - Math.PI / 2);
    p *= 1 - opt.dynamics + opt.dynamics * (0.6 + 0.7 * intensity);

    if (rand() > p) continue;

    const free: number[] = [];
    for (let l = 0; l < opt.keyMode; l++) if (laneBusyUntil[l] <= t) free.push(l);
    if (!free.length) continue;

    // Avoid immediate repeats (jacks) unless there is nothing else.
    const preferred = free.filter((l) => l !== lastLane);
    const pool = preferred.length ? preferred : free;
    const lane = pool[Math.floor(rand() * pool.length)];

    const roll = rand();
    if (roll < opt.holdChance && onBeat) {
      const d = holdOptions[Math.floor(rand() * holdOptions.length)] * beatMs;
      notes.push({ t, lane, type: 'hold', d });
      reserve(lane, t + d + beatMs * 0.4);
    } else if (roll < opt.holdChance + opt.slideChance) {
      const dir = rand() < 0.5 ? -1 : 1;
      const span = 1 + Math.floor(rand() * Math.max(1, opt.keyMode / 4));
      let toLane = lane + dir * span;
      if (toLane < 0 || toLane >= opt.keyMode) toLane = lane - dir * span;
      const d = beatMs * 0.5;
      // The destination must be free for the whole completion window, or the slide would
      // land in a lane that is still being held.
      const destUsable = toLane >= 0 && toLane < opt.keyMode && toLane !== lane && laneBusyUntil[toLane] <= t + d;
      if (!destUsable) {
        notes.push({ t, lane, type: 'tap' });
        reserve(lane, t + beatMs * 0.2);
      } else {
        notes.push({ t, lane, type: 'slide', toLane, d });
        reserve(lane, t + d + beatMs * 0.2);
        // Up to ~195 ms past the end at OD 0, so a tap there cannot contend with the slide.
        reserve(toLane, t + d + Math.max(beatMs * 0.2, 200));
      }
    } else {
      notes.push({ t, lane, type: 'tap' });
      reserve(lane, t + beatMs * 0.15);

      // Chords on downbeats add weight without hurting readability.
      if (isDownbeat && rand() < opt.chordChance) {
        const others = free.filter((l) => Math.abs(l - lane) >= 2);
        if (others.length) {
          const l2 = others[Math.floor(rand() * others.length)];
          notes.push({ t, lane: l2, type: 'tap' });
          reserve(l2, t + beatMs * 0.15);
        }
      }
    }
    lastLane = lane;
  }

  return notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
}

/**
 * Bump whenever `generatePattern`, the tier table or the track list changes, so existing
 * installs pick up the new built-in charts instead of keeping stale ones forever.
 */
const BUILTIN_REVISION = 4;

function slugOf(trackId: string): string {
  return trackId.replace('builtin:', 'builtin-');
}

export function seedBuiltins(): void {
  const stale = db.meta('builtinRevision') !== BUILTIN_REVISION;
  const wanted = new Set<string>();
  let created = 0;
  let refreshed = 0;

  for (const [ti, track] of BUILTIN_TRACKS.entries()) {
    const beatMs = 60_000 / track.bpm;
    const duration = Math.round(track.bars * 4 * beatMs);
    const set = CHART_SETS[track.id] ?? [];

    for (const [di, entry] of set.entries()) {
      const tier = TIERS[entry.tier];
      const id = `${slugOf(track.id)}-${entry.tier}-${entry.keyMode}k`;
      wanted.add(id);

      const existing = db.charts.findById(id);
      if (existing && !stale) continue;

      const notes = generatePattern(track.bpm, track.bars, {
        keyMode: entry.keyMode,
        step: tier.step,
        density: tier.density,
        holdChance: tier.hold,
        slideChance: tier.slide,
        chordChance: tier.chord,
        dynamics: tier.dynamics,
        seed: 0x9e3779b9 ^ (track.bpm * 1013 + ti * 7919 + di * 104729),
      });

      const shape = {
        title: track.title,
        artist: track.artist,
        difficulty: tier.name,
        level: entry.level ?? tier.level,
        keyMode: entry.keyMode,
        bpm: track.bpm,
        offset: 0,
        od: tier.od,
        audioUrl: track.id,
        duration,
        notes,
      };

      if (existing) {
        db.charts.update(id, (c) => {
          Object.assign(c, shape);
          c.updatedAt = Date.now();
        });
        refreshed++;
        continue;
      }

      // upsert, not insert: seeding must be idempotent no matter how often it runs.
      db.charts.upsert({
        id,
        ownerId: null,
        ...shape,
        source: 'builtin',
        isPublic: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        playCount: 0,
      } satisfies ChartDocument);
      created++;
    }
  }

  // Drop built-in charts from an older revision that no longer exist, along with the
  // scores and replays that referenced them — otherwise the song list keeps ghosts.
  let removed = 0;
  for (const chart of db.charts.filter((c) => c.source === 'builtin' && !wanted.has(c.id))) {
    db.scores.removeWhere((s) => s.chartId === chart.id);
    db.replays.removeWhere((r) => r.chartId === chart.id);
    db.charts.remove(chart.id);
    removed++;
  }

  if (stale) db.setMeta('builtinRevision', BUILTIN_REVISION);
  if (created || refreshed || removed) {
    console.log(
      `[seed] built-in charts: ${created} created, ${refreshed} refreshed, ${removed} retired (rev ${BUILTIN_REVISION})`,
    );
  }
}
