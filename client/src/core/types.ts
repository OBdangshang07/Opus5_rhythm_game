/* ------------------------------------------------------------------ *
 *  Shared engine vocabulary. Nothing in core/ imports Vue — the game
 *  engine is a standalone TypeScript module the UI merely drives.
 * ------------------------------------------------------------------ */

export type KeyMode = 4 | 6 | 8;
export const KEY_MODES: KeyMode[] = [4, 6, 8];

export type NoteType = 'tap' | 'hold' | 'slide';

/** Serialised note as it appears in chart JSON. `t` and `d` are milliseconds. */
export interface ChartNote {
  t: number;
  lane: number;
  type: NoteType;
  /** hold/slide duration */
  d?: number;
  /** slide destination lane */
  toLane?: number;
}

export interface Chart {
  id: string;
  ownerId?: string | null;
  title: string;
  artist: string;
  difficulty: string;
  level: number;
  keyMode: KeyMode;
  bpm: number;
  /** ms offset of the first beat */
  offset: number;
  /** Overall Difficulty, 0..10 */
  od: number;
  audioUrl: string;
  /** ms */
  duration: number;
  notes: ChartNote[];
  source?: 'builtin' | 'user' | 'auto';
  isPublic?: boolean;
  noteCount?: number;
  playCount?: number;
  createdAt?: number;
  updatedAt?: number;
}

export type Judgement = 'perfect' | 'great' | 'good' | 'bad' | 'miss';
export const JUDGEMENTS: Judgement[] = ['perfect', 'great', 'good', 'bad', 'miss'];

export interface JudgementCounts {
  perfect: number;
  great: number;
  good: number;
  bad: number;
  miss: number;
}

export function emptyCounts(): JudgementCounts {
  return { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
}

/** Mutable per-play state for one chart note. */
export interface RuntimeNote {
  index: number;
  t: number;
  lane: number;
  type: NoteType;
  /** hold/slide length in ms (0 for taps) */
  d: number;
  /** slide destination (equals `lane` for non-slides) */
  toLane: number;

  headJudged: boolean;
  headJudgement: Judgement | null;
  /** signed error in ms (hit - target); null when missed without input */
  headError: number | null;

  tailJudged: boolean;
  tailJudgement: Judgement | null;
  tailError: number | null;

  /** hold is currently pressed */
  holding: boolean;
  /** hold was released early -> broken */
  broken: boolean;
  /** slide head hit, waiting for the destination lane */
  sliding: boolean;

  /** every judgement resolved; renderer may drop it */
  resolved: boolean;
}

export function toRuntimeNote(n: ChartNote, index: number): RuntimeNote {
  return {
    index,
    t: n.t,
    lane: n.lane,
    type: n.type,
    d: n.type === 'tap' ? 0 : Math.max(30, n.d ?? (n.type === 'slide' ? 140 : 200)),
    toLane: n.type === 'slide' ? (n.toLane ?? n.lane) : n.lane,
    headJudged: false,
    headJudgement: null,
    headError: null,
    tailJudged: false,
    tailJudgement: null,
    tailError: null,
    holding: false,
    broken: false,
    sliding: false,
    resolved: false,
  };
}

/** Number of independently judged events (holds and slides judge twice). */
export function judgementCount(notes: readonly ChartNote[]): number {
  let n = 0;
  for (const note of notes) n += note.type === 'tap' ? 1 : 2;
  return n;
}

export interface PlayerConfig {
  audioOffset: number;
  visualOffset: number;
  scrollSpeed: number;
  keybinds: Record<string, string[]>;
  volume: { master: number; music: number; hitsound: number };
  gfx: { bloom: boolean; chromatic: boolean; particles: number; shake: boolean; perspective: number };
}

export const DEFAULT_CONFIG: PlayerConfig = {
  audioOffset: 0,
  visualOffset: 0,
  scrollSpeed: 1.0,
  keybinds: {
    '4': ['d', 'f', 'j', 'k'],
    '6': ['s', 'd', 'f', 'j', 'k', 'l'],
    '8': ['a', 's', 'd', 'f', 'j', 'k', 'l', ';'],
  },
  volume: { master: 0.9, music: 0.8, hitsound: 0.55 },
  gfx: { bloom: true, chromatic: true, particles: 1, shake: true, perspective: 0.62 },
};

/* ------------------------------- small maths ------------------------------- */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (t: number): number => t * t * (3 - 2 * t);
export const TAU = Math.PI * 2;
