import { clamp, type Judgement } from '../types';

/**
 * Timing windows.
 *
 * The spec values (±16 / ±33 / ±66 / ±100 ms) are the OD 5 reference. Overall Difficulty
 * scales them linearly: OD 0 widens every window by 30%, OD 10 tightens it by 30%.
 * Windows are expressed in *chart* time, so a rate mod makes them tighter in real time —
 * which is exactly why 2x is harder than 1x.
 */
export const BASE_WINDOWS = {
  perfect: 16,
  great: 33,
  good: 66,
  bad: 100,
} as const;

export type WindowSet = { perfect: number; great: number; good: number; bad: number };

/** Release windows are more forgiving than press windows — you cannot "aim" a release. */
export const TAIL_SCALE = 1.5;

export function odScale(od: number): number {
  return clamp(1 + (5 - clamp(od, 0, 10)) * 0.06, 0.7, 1.3);
}

export function windowsFor(od: number): WindowSet {
  const s = odScale(od);
  return {
    perfect: BASE_WINDOWS.perfect * s,
    great: BASE_WINDOWS.great * s,
    good: BASE_WINDOWS.good * s,
    bad: BASE_WINDOWS.bad * s,
  };
}

export function scaleWindows(w: WindowSet, k: number): WindowSet {
  return { perfect: w.perfect * k, great: w.great * k, good: w.good * k, bad: w.bad * k };
}

/** Grade an absolute timing error, or `null` when it falls outside every window. */
export function gradeFor(absError: number, w: WindowSet): Judgement | null {
  if (absError <= w.perfect) return 'perfect';
  if (absError <= w.great) return 'great';
  if (absError <= w.good) return 'good';
  if (absError <= w.bad) return 'bad';
  return null;
}

export const JUDGEMENT_COLORS: Record<Judgement, string> = {
  perfect: '#ffd76a',
  great: '#5fd4ff',
  good: '#f2f6ff',
  bad: '#c07ce8',
  miss: '#8b8fa3',
};

export const JUDGEMENT_LABELS: Record<Judgement, string> = {
  perfect: 'PERFECT',
  great: 'GREAT',
  good: 'GOOD',
  bad: 'BAD',
  miss: 'MISS',
};
