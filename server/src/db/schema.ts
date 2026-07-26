/** ------------------------------------------------------------------
 *  Persistence model.
 *  Every record is a plain JSON document with a string `id`.
 *  ------------------------------------------------------------------ */

export interface UserConfig {
  /** ms, -300..300 — compensates audio output latency (shifts judgement) */
  audioOffset: number;
  /** ms, -300..300 — compensates display latency (shifts note rendering only) */
  visualOffset: number;
  /** note scroll speed multiplier */
  scrollSpeed: number;
  /** per-keymode keybinds, e.g. { "4": ["d","f","j","k"] } */
  keybinds: Record<string, string[]>;
  /** master / music / hitsound volumes 0..1 */
  volume: { master: number; music: number; hitsound: number };
  /** graphics toggles */
  gfx: { bloom: boolean; chromatic: boolean; particles: number; shake: boolean; perspective: number };
}

export const DEFAULT_USER_CONFIG: UserConfig = {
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

export interface User {
  id: string;
  username: string;
  usernameLower: string;
  passwordHash: string;
  createdAt: number;
  config: UserConfig;
  stats: { playCount: number; totalScore: number; bestAccuracy: number };
}

export type NoteType = 'tap' | 'hold' | 'slide';

export type KeyModeValue = 4 | 6 | 8;

export interface ChartNote {
  /** ms from song start */
  t: number;
  /** 0-based lane */
  lane: number;
  type: NoteType;
  /** hold: duration in ms */
  d?: number;
  /** slide: destination lane */
  toLane?: number;
}

export interface ChartDocument {
  id: string;
  ownerId: string | null;
  title: string;
  artist: string;
  /** difficulty display name, e.g. "Insane" */
  difficulty: string;
  /** numeric star rating */
  level: number;
  keyMode: KeyModeValue;
  bpm: number;
  /** ms — first beat position */
  offset: number;
  /** Overall Difficulty 0..10 */
  od: number;
  /** relative url of the audio asset, e.g. /uploads/xxxx.mp3, or a bundled asset */
  audioUrl: string;
  /** ms */
  duration: number;
  notes: ChartNote[];
  /** 'builtin' | 'user' | 'auto' */
  source: 'builtin' | 'user' | 'auto';
  isPublic: boolean;
  createdAt: number;
  updatedAt: number;
  playCount: number;
}

export interface ScoreRecord {
  id: string;
  chartId: string;
  userId: string;
  username: string;
  score: number;
  accuracy: number;
  maxCombo: number;
  rank: string;
  counts: { perfect: number; great: number; good: number; bad: number; miss: number };
  /** normalised, sorted mod key, e.g. "HD,MR,RATE150" — used for leaderboard bucketing */
  modKey: string;
  mods: string[];
  rate: number;
  createdAt: number;
  replayId: string | null;
}

export interface ReplayRecord {
  id: string;
  chartId: string;
  userId: string;
  username: string;
  createdAt: number;
  /** flat encoded event stream, see client/src/core/game/Replay.ts */
  events: number[];
  meta: {
    keyMode: number;
    od: number;
    rate: number;
    mods: string[];
    score: number;
    accuracy: number;
    maxCombo: number;
    audioOffset: number;
    visualOffset: number;
  };
}

export interface Friendship {
  id: string;
  /** requester */
  fromId: string;
  /** addressee */
  toId: string;
  status: 'pending' | 'accepted' | 'blocked';
  createdAt: number;
  updatedAt: number;
}

export interface DbShape {
  version: number;
  /** Bumped whenever the built-in chart generator changes; triggers a regeneration. */
  builtinRevision?: number;
  users: User[];
  charts: ChartDocument[];
  scores: ScoreRecord[];
  replays: ReplayRecord[];
  friendships: Friendship[];
}

export const EMPTY_DB: DbShape = {
  version: 1,
  users: [],
  charts: [],
  scores: [],
  replays: [],
  friendships: [],
};
