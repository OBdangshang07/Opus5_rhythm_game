import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { db } from '../db/store.js';
import { verifyToken } from '../util/jwt.js';
import { shortId } from '../util/id.js';
import { addPresence, isOnline, removePresence, socketsOf } from './presence.js';
import { modKeyOf, normalizeMods } from '../game/scoring.js';

/* ----------------------------------- types ---------------------------------- */

interface Player {
  userId: string;
  username: string;
  ws: WebSocket;
  ready: boolean;
  /** live gameplay telemetry */
  live: { score: number; combo: number; accuracy: number; maxCombo: number; progress: number };
  result: null | { score: number; accuracy: number; maxCombo: number; rank: string };
}

interface Room {
  code: string;
  hostId: string;
  chartId: string | null;
  mods: string[];
  players: Player[];
  phase: 'lobby' | 'countdown' | 'playing' | 'finished';
  startAt: number | null;
  createdAt: number;
}

interface Ctx {
  userId: string;
  username: string;
  ws: WebSocket;
  roomCode: string | null;
  alive: boolean;
}

const rooms = new Map<string, Room>();
const ctxOf = new WeakMap<WebSocket, Ctx>();

/* --------------------------------- helpers --------------------------------- */

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function fail(ws: WebSocket, message: string): void {
  send(ws, { type: 'error', message });
}

function roomView(room: Room) {
  const chart = room.chartId ? db.charts.findById(room.chartId) : null;
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    startAt: room.startAt,
    mods: room.mods,
    modKey: modKeyOf(normalizeMods(room.mods)),
    chart: chart
      ? {
          id: chart.id,
          title: chart.title,
          artist: chart.artist,
          difficulty: chart.difficulty,
          keyMode: chart.keyMode,
          level: chart.level,
          noteCount: chart.notes.length,
        }
      : null,
    players: room.players.map((p) => ({
      userId: p.userId,
      username: p.username,
      ready: p.ready,
      isHost: p.userId === room.hostId,
      live: p.live,
      result: p.result,
    })),
  };
}

function broadcast(room: Room, msg: unknown, exceptUserId?: string): void {
  for (const p of room.players) {
    if (exceptUserId && p.userId === exceptUserId) continue;
    send(p.ws, msg);
  }
}

function pushState(room: Room): void {
  broadcast(room, { type: 'room:state', room: roomView(room) });
}

function destroyRoom(room: Room): void {
  rooms.delete(room.code);
}

function leaveRoom(ctx: Ctx): void {
  if (!ctx.roomCode) return;
  const room = rooms.get(ctx.roomCode);
  ctx.roomCode = null;
  if (!room) return;
  room.players = room.players.filter((p) => p.userId !== ctx.userId);
  if (room.players.length === 0) {
    destroyRoom(room);
    return;
  }
  if (room.hostId === ctx.userId) room.hostId = room.players[0].userId;
  if (room.phase === 'countdown' || room.phase === 'playing') {
    room.phase = 'lobby';
    room.startAt = null;
    for (const p of room.players) {
      p.ready = false;
      p.result = null;
      p.live = { score: 0, combo: 0, accuracy: 0, maxCombo: 0, progress: 0 };
    }
    broadcast(room, { type: 'room:aborted', reason: 'opponent left' });
  }
  pushState(room);
}

function newPlayer(ctx: Ctx): Player {
  return {
    userId: ctx.userId,
    username: ctx.username,
    ws: ctx.ws,
    ready: false,
    live: { score: 0, combo: 0, accuracy: 0, maxCombo: 0, progress: 0 },
    result: null,
  };
}

function maybeFinish(room: Room): void {
  // 'countdown' counts too: a player who fails or bails out during the run-in still
  // reports a result, and requiring 'playing' would leave the room deadlocked forever.
  if (room.phase !== 'playing' && room.phase !== 'countdown') return;
  if (!room.players.every((p) => p.result)) return;
  room.phase = 'finished';
  const ranked = [...room.players].sort((a, b) => (b.result!.score ?? 0) - (a.result!.score ?? 0));
  const winner = ranked.length > 1 && ranked[0].result!.score === ranked[1].result!.score ? null : ranked[0].userId;
  broadcast(room, {
    type: 'room:result',
    winnerId: winner,
    players: ranked.map((p) => ({ userId: p.userId, username: p.username, ...p.result! })),
  });
  pushState(room);
}

/* -------------------------------- message loop ------------------------------ */

type Incoming = Record<string, unknown> & { type?: string };

function handle(ctx: Ctx, msg: Incoming): void {
  switch (msg.type) {
    case 'ping':
      send(ctx.ws, { type: 'pong', t: Date.now(), clientT: msg.t ?? null });
      return;

    case 'room:create': {
      leaveRoom(ctx);
      let code = shortId(5);
      while (rooms.has(code)) code = shortId(5);
      const chartId = typeof msg.chartId === 'string' ? msg.chartId : null;
      const room: Room = {
        code,
        hostId: ctx.userId,
        chartId: chartId && db.charts.findById(chartId) ? chartId : null,
        mods: normalizeMods(msg.mods),
        players: [],
        phase: 'lobby',
        startAt: null,
        createdAt: Date.now(),
      };
      room.players.push(newPlayer(ctx));
      rooms.set(code, room);
      ctx.roomCode = code;
      send(ctx.ws, { type: 'room:joined', room: roomView(room) });
      return;
    }

    case 'room:join': {
      const code = String(msg.code ?? '').toUpperCase();
      const room = rooms.get(code);
      if (!room) return fail(ctx.ws, 'room not found');
      if (room.players.some((p) => p.userId === ctx.userId)) {
        ctx.roomCode = code;
        // Reconnect: swap in the new socket.
        const p = room.players.find((x) => x.userId === ctx.userId)!;
        p.ws = ctx.ws;
        send(ctx.ws, { type: 'room:joined', room: roomView(room) });
        return;
      }
      if (room.players.length >= 2) return fail(ctx.ws, 'room is full (2 players max)');
      if (room.phase !== 'lobby') return fail(ctx.ws, 'match already in progress');
      leaveRoom(ctx);
      room.players.push(newPlayer(ctx));
      ctx.roomCode = code;
      send(ctx.ws, { type: 'room:joined', room: roomView(room) });
      pushState(room);
      return;
    }

    case 'room:leave':
      leaveRoom(ctx);
      send(ctx.ws, { type: 'room:left' });
      return;

    case 'room:chart': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return fail(ctx.ws, 'not in a room');
      if (room.hostId !== ctx.userId) return fail(ctx.ws, 'only the host can pick the chart');
      if (room.phase !== 'lobby') return fail(ctx.ws, 'cannot change chart mid-match');
      const chartId = String(msg.chartId ?? '');
      if (!db.charts.findById(chartId)) return fail(ctx.ws, 'chart not found');
      room.chartId = chartId;
      room.mods = normalizeMods(msg.mods);
      for (const p of room.players) p.ready = false;
      pushState(room);
      return;
    }

    case 'room:ready': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return fail(ctx.ws, 'not in a room');
      const p = room.players.find((x) => x.userId === ctx.userId);
      if (!p) return;
      p.ready = msg.ready !== false;
      pushState(room);
      return;
    }

    case 'room:start': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return fail(ctx.ws, 'not in a room');
      if (room.hostId !== ctx.userId) return fail(ctx.ws, 'only the host can start');
      if (!room.chartId) return fail(ctx.ws, 'pick a chart first');
      if (room.players.length < 2) return fail(ctx.ws, 'waiting for an opponent');
      if (!room.players.every((p) => p.ready || p.userId === room.hostId)) {
        return fail(ctx.ws, 'opponent is not ready');
      }
      room.phase = 'countdown';
      // Both clients get the same absolute server timestamp; each one converts it
      // into its own AudioContext timeline when the countdown lands.
      room.startAt = Date.now() + 4000;
      for (const p of room.players) {
        p.result = null;
        p.live = { score: 0, combo: 0, accuracy: 0, maxCombo: 0, progress: 0 };
      }
      broadcast(room, {
        type: 'room:start',
        startAt: room.startAt,
        serverNow: Date.now(),
        chartId: room.chartId,
        mods: room.mods,
      });
      pushState(room);
      setTimeout(() => {
        if (rooms.get(room.code) === room && room.phase === 'countdown') {
          room.phase = 'playing';
          pushState(room);
        }
      }, 4100);
      return;
    }

    case 'room:progress': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return;
      const p = room.players.find((x) => x.userId === ctx.userId);
      if (!p) return;
      p.live = {
        score: Number(msg.score ?? 0) | 0,
        combo: Number(msg.combo ?? 0) | 0,
        accuracy: Math.max(0, Math.min(1, Number(msg.accuracy ?? 0))),
        maxCombo: Number(msg.maxCombo ?? 0) | 0,
        progress: Math.max(0, Math.min(1, Number(msg.progress ?? 0))),
      };
      broadcast(
        room,
        { type: 'opponent:progress', userId: p.userId, username: p.username, live: p.live, judgement: msg.judgement ?? null },
        ctx.userId,
      );
      return;
    }

    case 'room:finish': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return;
      const p = room.players.find((x) => x.userId === ctx.userId);
      if (!p) return;
      p.result = {
        score: Number(msg.score ?? 0) | 0,
        accuracy: Math.max(0, Math.min(1, Number(msg.accuracy ?? 0))),
        maxCombo: Number(msg.maxCombo ?? 0) | 0,
        rank: String(msg.rank ?? 'D'),
      };
      broadcast(room, { type: 'opponent:finished', userId: p.userId, result: p.result }, ctx.userId);
      maybeFinish(room);
      return;
    }

    case 'room:rematch': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return;
      room.phase = 'lobby';
      room.startAt = null;
      for (const p of room.players) {
        p.ready = false;
        p.result = null;
        p.live = { score: 0, combo: 0, accuracy: 0, maxCombo: 0, progress: 0 };
      }
      pushState(room);
      return;
    }

    case 'invite': {
      const room = ctx.roomCode ? rooms.get(ctx.roomCode) : null;
      if (!room) return fail(ctx.ws, 'create a room first');
      const username = String(msg.username ?? '').toLowerCase();
      const target = db.users.findOne((u) => u.usernameLower === username);
      if (!target) return fail(ctx.ws, 'no such user');
      if (!isOnline(target.id)) return fail(ctx.ws, `${username} is offline`);
      const chart = room.chartId ? db.charts.findById(room.chartId) : null;
      for (const ws of socketsOf(target.id)) {
        send(ws, {
          type: 'invite',
          from: ctx.username,
          code: room.code,
          chartTitle: chart?.title ?? null,
        });
      }
      send(ctx.ws, { type: 'invite:sent', to: target.username });
      return;
    }

    default:
      fail(ctx.ws, `unknown message type "${String(msg.type)}"`);
  }
}

/* ------------------------------- server wiring ------------------------------ */

export function attachRealtime(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    // Token may arrive as ?token= (browsers cannot set WS headers).
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    const token = url.searchParams.get('token') ?? '';
    const payload = verifyToken(token);
    if (!payload) {
      send(ws, { type: 'error', message: 'authentication required — connect with ?token=<jwt>' });
      ws.close(4001, 'unauthorized');
      return;
    }
    const user = db.users.findById(payload.sub);
    if (!user) {
      ws.close(4001, 'unknown user');
      return;
    }

    const ctx: Ctx = { userId: user.id, username: user.username, ws, roomCode: null, alive: true };
    ctxOf.set(ws, ctx);
    addPresence(user.id, ws);
    send(ws, { type: 'hello', user: { id: user.id, username: user.username }, serverNow: Date.now() });

    ws.on('pong', () => {
      ctx.alive = true;
    });

    ws.on('message', (raw) => {
      let msg: Incoming;
      try {
        msg = JSON.parse(String(raw)) as Incoming;
      } catch {
        fail(ws, 'malformed JSON');
        return;
      }
      try {
        handle(ctx, msg);
      } catch (err) {
        console.error('[ws] handler error', err);
        fail(ws, 'internal error');
      }
    });

    ws.on('close', () => {
      leaveRoom(ctx);
      removePresence(ctx.userId, ws);
    });
  });

  // Reap dead sockets.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const ctx = ctxOf.get(ws);
      if (!ctx) continue;
      if (!ctx.alive) {
        ws.terminate();
        continue;
      }
      ctx.alive = false;
      ws.ping();
    }
    // Drop rooms that have been empty/stale for over an hour.
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [code, room] of rooms) {
      if (room.players.length === 0 || room.createdAt < cutoff) rooms.delete(code);
    }
  }, 15_000);
  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}

export function roomList() {
  return [...rooms.values()]
    .filter((r) => r.phase === 'lobby' && r.players.length < 2)
    .map((r) => roomView(r));
}
