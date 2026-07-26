import { clamp, type ChartNote, type KeyMode } from '../types';
import type { AudioAnalysis, Onset } from './analysis';

export interface AutoGenOptions {
  keyMode: KeyMode;
  /** notes-per-second ceiling; the main difficulty dial */
  maxNps: number;
  /** 0..1 — fraction of eligible onsets that become holds */
  holdRate: number;
  /** 0..1 — fraction of eligible onset pairs that become slides */
  slideRate: number;
  /** 0..1 — chance a very strong onset also gets a second simultaneous note */
  chordRate: number;
  /** snap generated times to the beat grid */
  snapToGrid: boolean;
  /** grid subdivisions per beat used when snapping */
  snapDivisor: number;
  bpm: number;
  offsetMs: number;
}

export const DIFFICULTY_PRESETS = {
  easy: { maxNps: 2.2, holdRate: 0.22, slideRate: 0.0, chordRate: 0.04, od: 3, level: 2, name: 'Easy' },
  normal: { maxNps: 3.6, holdRate: 0.18, slideRate: 0.05, chordRate: 0.12, od: 5, level: 4, name: 'Normal' },
  hard: { maxNps: 5.5, holdRate: 0.14, slideRate: 0.1, chordRate: 0.25, od: 6.5, level: 7, name: 'Hard' },
  insane: { maxNps: 8, holdRate: 0.1, slideRate: 0.14, chordRate: 0.4, od: 8, level: 10, name: 'Insane' },
  extra: { maxNps: 11, holdRate: 0.08, slideRate: 0.16, chordRate: 0.55, od: 9, level: 13, name: 'Extra' },
} as const;

export type DifficultyKey = keyof typeof DIFFICULTY_PRESETS;

export function defaultOptions(
  difficulty: DifficultyKey,
  keyMode: KeyMode,
  analysis: Pick<AudioAnalysis, 'bpm' | 'offsetMs'>,
): AutoGenOptions {
  const p = DIFFICULTY_PRESETS[difficulty];
  return {
    keyMode,
    maxNps: p.maxNps,
    holdRate: p.holdRate,
    slideRate: p.slideRate,
    chordRate: p.chordRate,
    snapToGrid: true,
    snapDivisor: 4,
    bpm: analysis.bpm,
    offsetMs: analysis.offsetMs,
  };
}

/** Deterministic PRNG so regenerating with the same inputs yields the same chart. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Turn detected onsets into a playable chart.
 *
 * The hard part is not *finding* the onsets, it is producing something a human hand can
 * play: the generator thins onsets down to the NPS budget keeping the strongest ones,
 * maps spectral centroid to lanes so bass and hats live in different columns, alternates
 * hands on fast passages, and never places two notes in one lane closer than the
 * physical re-press time.
 */
export function generateNotes(analysis: AudioAnalysis, options: AutoGenOptions): ChartNote[] {
  const { keyMode } = options;
  const rand = mulberry32(Math.round(options.bpm * 1000) ^ (analysis.onsets.length * 2654435761));
  const beatMs = 60_000 / Math.max(20, options.bpm);
  const stepMs = beatMs / Math.max(1, options.snapDivisor);

  /* ------------------------- 1. thin onsets to the NPS budget ------------------------- */

  const minGap = 1000 / Math.max(0.5, options.maxNps);
  const kept: Onset[] = [];
  // Greedy strongest-first selection honours the gap without dropping loud transients.
  const byStrength = [...analysis.onsets].sort((a, b) => b.strength - a.strength);
  const chosen: number[] = [];
  for (const o of byStrength) {
    let ok = true;
    for (const t of chosen) {
      if (Math.abs(t - o.t) < minGap * 0.62) {
        ok = false;
        break;
      }
    }
    if (ok) {
      chosen.push(o.t);
      kept.push(o);
    }
  }
  kept.sort((a, b) => a.t - b.t);

  /* --------------------------- 2. centroid -> lane mapping --------------------------- */

  // Rank-normalise centroid: absolute values differ wildly between genres, ranks do not.
  const centroids = kept.map((o) => o.centroid).sort((a, b) => a - b);
  const rankOf = (c: number) => {
    if (!centroids.length) return 0.5;
    let lo = 0;
    let hi = centroids.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (centroids[mid] < c) lo = mid + 1;
      else hi = mid;
    }
    return lo / Math.max(1, centroids.length - 1);
  };

  const notes: ChartNote[] = [];
  const laneFreeAt = new Array<number>(keyMode).fill(-1e9);
  const REPRESS_MS = 78;
  /**
   * A slide's destination lane stays reserved past the end of the slide for the widest
   * possible tail window (BAD 100ms × 1.3 OD-0 scale × 1.5 tail scale ≈ 195ms). Without
   * this a tap could land inside the slide's completion window, and a single press cannot
   * satisfy both.
   */
  const SLIDE_TAIL_GUARD = 200;
  /**
   * Reservations only ever extend. Assigning would let a short note shorten a long hold's
   * block, after which a later note could be placed in a lane that is still held — one
   * finger cannot both sustain a hold and press again in the same column.
   */
  const reserve = (lane: number, until: number) => {
    if (until > laneFreeAt[lane]) laneFreeAt[lane] = until;
  };
  let lastLane = -1;
  let lastHand = -1;
  let lastT = -1e9;

  const snap = (t: number) => {
    if (!options.snapToGrid) return t;
    const rel = t - options.offsetMs;
    const snapped = Math.round(rel / stepMs) * stepMs + options.offsetMs;
    // Only snap when the grid is genuinely close, otherwise trust the detector.
    // Snapping can push an onset near t=0 behind the start of the song; those are dropped
    // by the caller rather than clamped, so nothing lands on top of the first frame.
    return Math.abs(snapped - t) <= stepMs * 0.42 ? snapped : t;
  };

  const laneFor = (o: Onset, t: number, forbid: number[] = []): number => {
    const rank = rankOf(o.centroid);
    // Low-frequency-dominant hits gravitate to the outside columns, highs to the middle-right.
    const bassBias = o.bands[0] > o.bands[2] * 1.35 ? -0.18 : 0;
    const ideal = clamp(rank + bassBias, 0, 0.9999) * keyMode;
    const order: number[] = [];
    const base = Math.floor(ideal);
    for (let d = 0; d < keyMode; d++) {
      if (base + d < keyMode) order.push(base + d);
      if (d > 0 && base - d >= 0) order.push(base - d);
    }

    const hand = (l: number) => (l < keyMode / 2 ? 0 : 1);
    const fast = t - lastT < beatMs * 0.4;

    let fallback = -1;
    for (const l of order) {
      if (forbid.includes(l)) continue;
      if (laneFreeAt[l] > t) continue;
      if (fallback < 0) fallback = l;
      if (l === lastLane && keyMode > 2) continue; // avoid jacks
      if (fast && keyMode >= 6 && hand(l) === lastHand) continue; // alternate hands on streams
      return l;
    }
    return fallback >= 0 ? fallback : -1;
  };

  /* ------------------------------ 3. place the notes ------------------------------ */

  for (let i = 0; i < kept.length; i++) {
    const o = kept[i];
    const t = snap(o.t);
    if (t < 0) continue;
    const next = kept[i + 1];
    const gapToNext = next ? snap(next.t) - t : Infinity;

    // ---- slide: two quick onsets with a big timbral jump read as a sweep ----
    if (
      next &&
      options.slideRate > 0 &&
      gapToNext > 45 &&
      gapToNext < beatMs * 0.55 &&
      Math.abs(rankOf(next.centroid) - rankOf(o.centroid)) > 0.22 &&
      rand() < options.slideRate * 2.2
    ) {
      const from = laneFor(o, t);
      if (from >= 0) {
        const to = laneFor(next, t, [from]);
        const d = clamp(gapToNext, 70, beatMs * 0.9);
        // The destination must still be free when the slide lands there, not merely when
        // it starts — otherwise it arrives in a lane that is in the middle of a hold.
        if (to >= 0 && to !== from && laneFreeAt[to] <= t + d) {
          notes.push({ t, lane: from, type: 'slide', toLane: to, d });
          reserve(from, t + REPRESS_MS);
          reserve(to, t + d + SLIDE_TAIL_GUARD);
          lastLane = to;
          lastHand = to < keyMode / 2 ? 0 : 1;
          lastT = t;
          i++; // the second onset is consumed by the slide
          continue;
        }
      }
    }

    const lane = laneFor(o, t);
    if (lane < 0) continue;

    // ---- hold: sustained energy with breathing room afterwards ----
    const frame = Math.round(t / analysis.hopMs);
    const sustain = sustainLength(analysis, frame, gapToNext);
    if (options.holdRate > 0 && sustain > beatMs * 0.75 && rand() < options.holdRate * 2.6) {
      const d = clamp(Math.min(sustain, gapToNext - beatMs * 0.2), beatMs * 0.5, beatMs * 8);
      notes.push({ t, lane, type: 'hold', d });
      reserve(lane, t + d + REPRESS_MS);
      lastLane = lane;
      lastHand = lane < keyMode / 2 ? 0 : 1;
      lastT = t;
      continue;
    }

    notes.push({ t, lane, type: 'tap' });
    reserve(lane, t + REPRESS_MS);

    // ---- chord: reinforce the loudest transients ----
    if (o.strength > 0.55 && keyMode >= 4 && rand() < options.chordRate) {
      const partner = laneFor(o, t, [lane, lane - 1, lane + 1]);
      if (partner >= 0 && Math.abs(partner - lane) >= 2) {
        notes.push({ t, lane: partner, type: 'tap' });
        reserve(partner, t + REPRESS_MS);
      }
    }

    lastLane = lane;
    lastHand = lane < keyMode / 2 ? 0 : 1;
    lastT = t;
  }

  return notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
}

/** How long the signal stays energetic after `frame` — the cue for a hold note. */
function sustainLength(analysis: AudioAnalysis, frame: number, gapToNext: number): number {
  const { rms, hopMs } = analysis;
  if (frame < 0 || frame >= rms.length) return 0;
  const reference = rms[frame];
  if (reference < 0.06) return 0;
  const floorLevel = reference * 0.55;
  const limit = Math.min(rms.length - 1, frame + Math.round(Math.min(gapToNext, 4000) / hopMs));
  let f = frame + 1;
  let quiet = 0;
  for (; f <= limit; f++) {
    if (rms[f] < floorLevel) {
      if (++quiet > 4) break;
    } else {
      quiet = 0;
    }
  }
  return (f - frame) * hopMs;
}

/** Aggregate stats shown in the editor / generator UI. */
export function chartStats(notes: readonly ChartNote[], durationMs: number) {
  const counts = { tap: 0, hold: 0, slide: 0 };
  for (const n of notes) counts[n.type]++;
  const seconds = Math.max(1, durationMs / 1000);
  // Peak density over a sliding 2-second window.
  let peak = 0;
  for (let i = 0; i < notes.length; i++) {
    let j = i;
    while (j < notes.length && notes[j].t - notes[i].t <= 2000) j++;
    peak = Math.max(peak, (j - i) / 2);
  }
  return {
    total: notes.length,
    ...counts,
    nps: Math.round((notes.length / seconds) * 100) / 100,
    peakNps: Math.round(peak * 100) / 100,
  };
}
