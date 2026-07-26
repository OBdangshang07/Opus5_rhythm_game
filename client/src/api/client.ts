import type { Chart, ChartNote, JudgementCounts, KeyMode, PlayerConfig } from '@/core/types';

export interface ApiUser {
  id: string;
  username: string;
  createdAt: number;
  config: PlayerConfig;
  stats: { playCount: number; totalScore: number; bestAccuracy: number };
}

export interface ChartSummary extends Omit<Chart, 'notes'> {
  noteCount: number;
  ownerId: string | null;
  source: 'builtin' | 'user' | 'auto';
  isPublic: boolean;
  playCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScoreRow {
  id: string;
  chartId: string;
  userId: string;
  username: string;
  score: number;
  accuracy: number;
  maxCombo: number;
  rank: string;
  counts: JudgementCounts;
  modKey: string;
  mods: string[];
  rate: number;
  createdAt: number;
  replayId: string | null;
  position?: number;
  chartTitle?: string;
  chartDifficulty?: string;
}

export interface ReplaySummary {
  id: string;
  chartId: string;
  username: string;
  createdAt: number;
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

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'neonbeat.token';

let token: string | null = localStorage.getItem(TOKEN_KEY);

export function getToken(): string | null {
  return token;
}

export function setToken(next: string | null): void {
  token = next;
  if (next) localStorage.setItem(TOKEN_KEY, next);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) headers.set('Authorization', `Bearer ${token}`);

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, '无法连接到服务器，请确认后端已启动 (npm run dev:server)');
  }

  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.error === 'string' ? data.error : `请求失败 (${res.status})`,
      data.issues as { path: string; message: string }[] | undefined,
    );
  }
  return data as T;
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const put = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) });
const del = <T>(path: string) => request<T>(path, { method: 'DELETE' });

export interface ChartPayload {
  title: string;
  artist: string;
  difficulty: string;
  level: number;
  keyMode: KeyMode;
  bpm: number;
  offset: number;
  od: number;
  audioUrl: string;
  duration: number;
  notes: ChartNote[];
  source: 'user' | 'auto';
  isPublic: boolean;
}

export const api = {
  health: () => get<{ ok: boolean; online: number; users: number; charts: number; scores: number }>('/health'),

  /* ------------------------------- auth ------------------------------ */
  register: (username: string, password: string) =>
    post<{ token: string; user: ApiUser }>('/register', { username, password }),
  login: (username: string, password: string) =>
    post<{ token: string; user: ApiUser }>('/login', { username, password }),
  me: () => get<{ user: ApiUser }>('/me'),
  saveConfig: (patch: Partial<PlayerConfig>) => put<{ config: PlayerConfig }>('/me/config', patch),
  searchUsers: (q: string) => get<{ users: { id: string; username: string }[] }>(`/users?q=${encodeURIComponent(q)}`),

  /* ------------------------------ charts ----------------------------- */
  charts: (params: { q?: string; keyMode?: number; source?: string; mine?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.keyMode) qs.set('keyMode', String(params.keyMode));
    if (params.source) qs.set('source', params.source);
    if (params.mine) qs.set('mine', '1');
    const s = qs.toString();
    return get<{ charts: ChartSummary[] }>(`/charts${s ? `?${s}` : ''}`);
  },
  chart: (id: string) => get<{ chart: Chart }>(`/charts/${id}`),
  createChart: (payload: ChartPayload) => post<{ chart: Chart }>('/charts', payload),
  updateChart: (id: string, payload: ChartPayload) => put<{ chart: Chart }>(`/charts/${id}`, payload),
  deleteChart: (id: string) => del<{ ok: boolean }>(`/charts/${id}`),
  markPlayed: (id: string) => post<{ ok: boolean }>(`/charts/${id}/played`),

  uploadAudio: async (file: File, onProgress?: (frac: number) => void) => {
    const form = new FormData();
    form.append('audio', file);
    // XHR rather than fetch so the upload can report progress.
    return new Promise<{ audioUrl: string; originalName: string; bytes: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/charts/audio');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress?.(e.loaded / e.total);
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) resolve(data);
          else reject(new ApiError(xhr.status, data.error ?? '上传失败'));
        } catch {
          reject(new ApiError(xhr.status, '上传响应无法解析'));
        }
      };
      xhr.onerror = () => reject(new ApiError(0, '上传失败：网络错误'));
      xhr.send(form);
    });
  },

  /* ------------------------------ scores ----------------------------- */
  submitScore: (payload: {
    chartId: string;
    score: number;
    accuracy: number;
    maxCombo: number;
    counts: JudgementCounts;
    mods: string[];
    replay?: { events: number[]; audioOffset: number; visualOffset: number };
  }) => post<{ score: ScoreRow; placement: number; boardSize: number }>('/scores', payload),

  leaderboard: (params: { chartId?: string; modKey?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.chartId) qs.set('chartId', params.chartId);
    if (params.modKey) qs.set('modKey', params.modKey);
    if (params.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return get<{
      scope: 'chart' | 'global';
      chart?: { id: string; title: string; difficulty: string; keyMode: number };
      availableModKeys?: string[];
      rows: ScoreRow[] | { userId: string; username: string; total: number; plays: number; bestAcc: number }[];
      you?: ScoreRow | null;
    }>(`/leaderboard${s ? `?${s}` : ''}`);
  },
  myScores: () => get<{ scores: ScoreRow[] }>('/scores/me'),

  /* ----------------------------- replays ---------------------------- */
  replays: (params: { chartId?: string; userId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.chartId) qs.set('chartId', params.chartId);
    if (params.userId) qs.set('userId', params.userId);
    const s = qs.toString();
    return get<{ replays: ReplaySummary[] }>(`/replays${s ? `?${s}` : ''}`);
  },
  replay: (id: string) =>
    get<{ replay: ReplaySummary & { events: number[] } }>(`/replays/${id}`),

  /* ----------------------------- friends ---------------------------- */
  friends: () =>
    get<{
      friends: FriendEntry[];
      incoming: FriendEntry[];
      outgoing: FriendEntry[];
    }>('/friends'),
  addFriend: (username: string) => post<{ friendship: FriendEntry }>('/friends/request', { username }),
  respondFriend: (id: string, accept: boolean) => post<unknown>(`/friends/${id}/respond`, { accept }),
  removeFriend: (id: string) => del<{ ok: boolean }>(`/friends/${id}`),

  rooms: () => get<{ rooms: RoomView[] }>('/rooms'),
};

export interface FriendEntry {
  id: string;
  status: 'pending' | 'accepted' | 'blocked';
  direction: 'incoming' | 'outgoing';
  createdAt: number;
  user: {
    id: string;
    username: string;
    online: boolean;
    stats: { playCount: number; totalScore: number; bestAccuracy: number } | null;
  };
}

export interface RoomPlayerView {
  userId: string;
  username: string;
  ready: boolean;
  isHost: boolean;
  live: { score: number; combo: number; accuracy: number; maxCombo: number; progress: number };
  result: null | { score: number; accuracy: number; maxCombo: number; rank: string };
}

export interface RoomView {
  code: string;
  hostId: string;
  phase: 'lobby' | 'countdown' | 'playing' | 'finished';
  startAt: number | null;
  mods: string[];
  modKey: string;
  chart: null | {
    id: string;
    title: string;
    artist: string;
    difficulty: string;
    keyMode: KeyMode;
    level: number;
    noteCount: number;
  };
  players: RoomPlayerView[];
}
