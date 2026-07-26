/**
 * Server-side mirror of the client scoring model (client/src/core/game/Scoring.ts).
 * Used to validate submitted results — a client can lie, but not past these bounds.
 * Keep the two files in sync; the constants are intentionally duplicated rather than
 * shared through a package so client and server stay independently deployable.
 */

export const ACC_WEIGHT = {
  perfect: 1,
  great: 0.9,
  good: 0.65,
  bad: 0.3,
  miss: 0,
} as const;

export const ACC_PART = 700_000;
export const COMBO_PART = 300_000;

export type ModName = 'HD' | 'MR' | 'DT' | 'NC' | 'HT';
const ALL_MODS: ModName[] = ['HD', 'MR', 'DT', 'NC', 'HT'];

const MOD_MULTIPLIER: Record<ModName, number> = {
  HD: 1.06,
  MR: 1.0,
  DT: 1.12,
  NC: 1.24,
  HT: 0.5,
};

const MOD_RATE: Partial<Record<ModName, number>> = { DT: 1.5, NC: 2.0, HT: 0.5 };

export function normalizeMods(input: unknown): ModName[] {
  if (!Array.isArray(input)) return [];
  const set = new Set<ModName>();
  for (const raw of input) {
    const m = String(raw).toUpperCase() as ModName;
    if (ALL_MODS.includes(m)) set.add(m);
  }
  // Rate mods are mutually exclusive; keep the strongest declared one.
  const rateMods = (['NC', 'DT', 'HT'] as ModName[]).filter((m) => set.has(m));
  if (rateMods.length > 1) for (const m of rateMods.slice(1)) set.delete(m);
  return ALL_MODS.filter((m) => set.has(m));
}

export function rateForMods(mods: ModName[]): number {
  for (const m of mods) {
    const r = MOD_RATE[m];
    if (r) return r;
  }
  return 1;
}

export function modMultiplier(mods: ModName[]): number {
  return mods.reduce((acc, m) => acc * MOD_MULTIPLIER[m], 1);
}

/** Stable bucket key for the leaderboard: mod combination is part of the identity. */
export function modKeyOf(mods: ModName[]): string {
  return mods.length ? mods.join('+') : 'NM';
}

/** Number of independently judged events in a chart (holds & slides judge twice). */
export function judgementCount(notes: { type: string }[]): number {
  let n = 0;
  for (const note of notes) n += note.type === 'tap' ? 1 : 2;
  return n;
}

export interface Counts {
  perfect: number;
  great: number;
  good: number;
  bad: number;
  miss: number;
}

export function accuracyOf(c: Counts): number {
  const total = c.perfect + c.great + c.good + c.bad + c.miss;
  if (total === 0) return 0;
  const weighted =
    c.perfect * ACC_WEIGHT.perfect +
    c.great * ACC_WEIGHT.great +
    c.good * ACC_WEIGHT.good +
    c.bad * ACC_WEIGHT.bad;
  return weighted / total;
}

/** Highest score reachable with these counts (assumes best possible combo distribution). */
export function maxScoreFor(c: Counts, mods: ModName[]): number {
  const total = c.perfect + c.great + c.good + c.bad + c.miss;
  if (total === 0) return 0;
  return Math.ceil((ACC_PART * accuracyOf(c) + COMBO_PART) * modMultiplier(mods)) + 2;
}

export function rankOf(accuracy: number, miss: number): string {
  if (accuracy >= 0.99 && miss === 0) return 'SS';
  if (accuracy >= 0.95) return 'S';
  if (accuracy >= 0.9) return 'A';
  if (accuracy >= 0.8) return 'B';
  if (accuracy >= 0.7) return 'C';
  return 'D';
}
