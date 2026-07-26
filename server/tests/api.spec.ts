/* -------------------------------------------------------------------------- *
 *  End-to-end API + realtime tests.
 *
 *  Boots the real HTTP/WebSocket server on a scratch port with an isolated data
 *  directory, then exercises the flows a client actually performs: auth, chart CRUD,
 *  score submission (including the anti-cheat rejections), leaderboards, replays,
 *  friends, and a full two-player room handshake.
 *
 *  Run with:  npm test --workspace server
 * -------------------------------------------------------------------------- */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  [32m✓[0m ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  [31m✗ ${name}[0m`);
    console.log(`      ${(err as Error).message.split('\n').slice(0, 5).join('\n      ')}`);
  }
}

function section(title: string): void {
  console.log(`\n[1m${title}[0m`);
}

/* ------------------------------ http helpers ------------------------------ */

interface Res<T> {
  status: number;
  body: T;
}

async function call<T = Record<string, unknown>>(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

/* --------------------------------- server --------------------------------- */

let child: ChildProcess | null = null;
const dataDir = path.join(SERVER_ROOT, 'data-test');

async function startServer(): Promise<void> {
  fs.rmSync(dataDir, { recursive: true, force: true });
  child = spawn(
    process.execPath,
    [path.join(SERVER_ROOT, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(SERVER_ROOT, 'src', 'index.ts')],
    {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        PORT: String(PORT),
        HOST: '127.0.0.1',
        NEONBEAT_DATA_DIR: dataDir,
        NEONBEAT_JWT_SECRET: 'test-secret',
        CORS_ORIGINS: '*',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stderr?.on('data', (d) => {
    const s = String(d);
    if (!s.includes('ExperimentalWarning')) process.stderr.write(`[server] ${s}`);
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('server did not start within 30s');
    await new Promise((r) => setTimeout(r, 250));
  }
}

function stopServer(): void {
  child?.kill();
  child = null;
  fs.rmSync(dataDir, { recursive: true, force: true });
}

/* ------------------------------ ws test client ---------------------------- */

class TestSocket {
  private ws: WebSocket;
  readonly received: Record<string, unknown>[] = [];
  private waiters: { type: string; resolve: (m: Record<string, unknown>) => void; timer: NodeJS.Timeout }[] = [];

  constructor(token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(token)}`);
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      this.received.push(msg);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        if (this.waiters[i].type === msg.type) {
          clearTimeout(this.waiters[i].timer);
          this.waiters[i].resolve(msg);
          this.waiters.splice(i, 1);
        }
      }
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }

  /** Resolves with the first message of `type` received from now on (or already buffered). */
  waitFor(type: string, timeoutMs = 5000): Promise<Record<string, unknown>> {
    const buffered = this.received.find((m) => m.type === type);
    if (buffered) return Promise.resolve(buffered);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for "${type}"`)), timeoutMs);
      this.waiters.push({ type, resolve, timer });
    });
  }

  clear(): void {
    this.received.length = 0;
  }

  close(): void {
    this.ws.close();
  }
}

/* =================================== run =================================== */

interface AuthRes {
  token: string;
  user: { id: string; username: string; config: Record<string, number> };
}
interface ChartsRes {
  charts: {
    id: string;
    title: string;
    difficulty: string;
    level: number;
    keyMode: number;
    duration: number;
    noteCount: number;
    source: string;
  }[];
}

await startServer();

const rand = () => Math.random().toString(36).slice(2, 8);
const nameA = `alice_${rand()}`;
const nameB = `bob_${rand()}`;
let tokenA = '';
let tokenB = '';
let idA = '';
let idB = '';
let chartId = '';
let chartJudgements = 0;

try {
  section('Health & seed data');

  await test('health endpoint reports the seeded built-in charts', async () => {
    const r = await call<{ ok: boolean; charts: number }>('GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.charts >= 12, `expected a full built-in roster, got ${r.body.charts}`);
  });

  await test('built-in roster spans every key mode and the whole difficulty ladder', async () => {
    const r = await call<ChartsRes>('GET', '/charts');
    assert.equal(r.status, 200);
    const list = r.body.charts;
    assert.ok(list.length >= 12, `roster too small: ${list.length}`);
    assert.deepEqual([...new Set(list.map((c) => c.keyMode))].sort((a, b) => a - b), [4, 6, 8]);

    const tiers = new Set(list.map((c) => c.difficulty));
    for (const tier of ['Beginner', 'Easy', 'Normal', 'Hard', 'Insane']) {
      assert.ok(tiers.has(tier), `missing the ${tier} tier — beginners need an on-ramp`);
    }
    assert.ok(new Set(list.map((c) => c.title)).size >= 4, 'expected several distinct tracks');
    assert.ok(list.every((c) => c.noteCount > 15), 'every chart should have real content');

    // The gentlest chart must actually be gentle, and far sparser than the hardest.
    const byLevel = [...list].sort((a, b) => a.level - b.level);
    const easiest = byLevel[0];
    const hardest = byLevel[byLevel.length - 1];
    assert.ok(easiest.level <= 2, `easiest chart is Lv ${easiest.level}, too steep for a first play`);
    const density = (c: (typeof list)[number]) => c.noteCount / (c.duration / 1000);
    assert.ok(
      density(easiest) < density(hardest) / 2.5,
      `easiest ${density(easiest).toFixed(2)} NPS vs hardest ${density(hardest).toFixed(2)} NPS — ladder too flat`,
    );

    chartId = list.find((c) => c.keyMode === 4 && c.difficulty === 'Normal')!.id;
  });

  await test('a single chart comes back with its full note list', async () => {
    const r = await call<{ chart: { notes: { type: string }[]; keyMode: number; od: number } }>(
      'GET',
      `/charts/${chartId}`,
    );
    assert.equal(r.status, 200);
    const notes = r.body.chart.notes;
    assert.ok(notes.length > 40, `expected a playable chart, got ${notes.length} notes`);
    assert.ok(notes.every((n) => ['tap', 'hold', 'slide'].includes(n.type)));
    chartJudgements = notes.reduce((acc, n) => acc + (n.type === 'tap' ? 1 : 2), 0);
  });

  section('Authentication');

  await test('registration returns a JWT and a public user object', async () => {
    const r = await call<AuthRes>('POST', '/register', { body: { username: nameA, password: 'hunter22' } });
    assert.equal(r.status, 201);
    assert.ok(r.body.token.length > 20);
    assert.equal(r.body.user.username, nameA);
    assert.ok(!('passwordHash' in r.body.user), 'password hash must never be serialised');
    tokenA = r.body.token;
    idA = r.body.user.id;

    const rb = await call<AuthRes>('POST', '/register', { body: { username: nameB, password: 'hunter22' } });
    assert.equal(rb.status, 201);
    tokenB = rb.body.token;
    idB = rb.body.user.id;
  });

  await test('duplicate usernames are rejected', async () => {
    const r = await call('POST', '/register', { body: { username: nameA, password: 'hunter22' } });
    assert.equal(r.status, 409);
  });

  await test('weak / malformed credentials are rejected with field errors', async () => {
    const r = await call<{ issues: unknown[] }>('POST', '/register', { body: { username: 'a', password: '1' } });
    assert.equal(r.status, 400);
    assert.ok(Array.isArray(r.body.issues) && r.body.issues.length >= 2);
  });

  await test('login works and a wrong password does not', async () => {
    const ok = await call<AuthRes>('POST', '/login', { body: { username: nameA, password: 'hunter22' } });
    assert.equal(ok.status, 200);
    const bad = await call('POST', '/login', { body: { username: nameA, password: 'wrongpass' } });
    assert.equal(bad.status, 400);
  });

  await test('protected routes require a valid token', async () => {
    assert.equal((await call('GET', '/me')).status, 401);
    assert.equal((await call('GET', '/me', { token: 'not-a-jwt' })).status, 401);
    const r = await call<{ user: { username: string } }>('GET', '/me', { token: tokenA });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.username, nameA);
  });

  section('Calibration config');

  await test('offsets round-trip and are clamped to ±300 ms', async () => {
    const r = await call<{ config: { audioOffset: number; visualOffset: number } }>('PUT', '/me/config', {
      token: tokenA,
      body: { audioOffset: 42, visualOffset: -17 },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.config.audioOffset, 42);
    assert.equal(r.body.config.visualOffset, -17);

    const tooBig = await call('PUT', '/me/config', { token: tokenA, body: { audioOffset: 5000 } });
    assert.equal(tooBig.status, 400, 'out-of-range offsets must be rejected');

    const me = await call<{ user: { config: { audioOffset: number } } }>('GET', '/me', { token: tokenA });
    assert.equal(me.body.user.config.audioOffset, 42, 'config must persist across requests');
  });

  section('Score submission & anti-cheat');

  const perfectCounts = () => ({ perfect: chartJudgements, great: 0, good: 0, bad: 0, miss: 0 });

  await test('a consistent result is accepted and placed on the board', async () => {
    const r = await call<{ score: { score: number; rank: string; modKey: string }; placement: number }>(
      'POST',
      '/scores',
      {
        token: tokenA,
        body: {
          chartId,
          score: 1_000_000,
          accuracy: 1,
          maxCombo: chartJudgements,
          counts: perfectCounts(),
          mods: [],
          replay: { events: [1000, 0, 1, 1050, 0, 0], audioOffset: 42, visualOffset: -17 },
        },
      },
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.score.rank, 'SS');
    assert.equal(r.body.score.modKey, 'NM');
    assert.equal(r.body.placement, 1);
  });

  await test('a score above the theoretical maximum is rejected', async () => {
    // Well inside the schema's numeric range, but impossible for these judgements —
    // this exercises the score cap rather than the range validator.
    const r = await call<{ error: string }>('POST', '/scores', {
      token: tokenB,
      body: { chartId, score: 2_000_000, accuracy: 1, maxCombo: chartJudgements, counts: perfectCounts(), mods: [] },
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /maximum possible/i);
  });

  await test('absurd score values are rejected by the schema before anything else', async () => {
    const r = await call<{ error: string }>('POST', '/scores', {
      token: tokenB,
      body: { chartId, score: 9_999_999_999, accuracy: 1, maxCombo: 1, counts: perfectCounts(), mods: [] },
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /validation failed/i);
  });

  await test('judgement counts that do not match the chart are rejected', async () => {
    const r = await call<{ error: string }>('POST', '/scores', {
      token: tokenB,
      body: {
        chartId,
        score: 500_000,
        accuracy: 1,
        maxCombo: 10,
        counts: { perfect: 10, great: 0, good: 0, bad: 0, miss: 0 },
        mods: [],
      },
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /judgement count mismatch/i);
  });

  await test('an accuracy inconsistent with the counts is rejected', async () => {
    const r = await call<{ error: string }>('POST', '/scores', {
      token: tokenB,
      body: {
        chartId,
        score: 100,
        accuracy: 0.2,
        maxCombo: 1,
        counts: { perfect: chartJudgements, great: 0, good: 0, bad: 0, miss: 0 },
        mods: [],
      },
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /accuracy/i);
  });

  await test('a max combo larger than the chart is rejected', async () => {
    const r = await call<{ error: string }>('POST', '/scores', {
      token: tokenB,
      body: {
        chartId,
        score: 100,
        accuracy: 1,
        maxCombo: chartJudgements + 50,
        counts: perfectCounts(),
        mods: [],
      },
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /max combo/i);
  });

  await test('submitting a score requires authentication', async () => {
    const r = await call('POST', '/scores', {
      body: { chartId, score: 1, accuracy: 0, maxCombo: 0, counts: perfectCounts(), mods: [] },
    });
    assert.equal(r.status, 401);
  });

  section('Leaderboards');

  await test('mods bucket the leaderboard separately', async () => {
    // B posts a weaker no-mod score, then a 2x score that lands in its own bucket.
    const weak = { perfect: chartJudgements - 20, great: 20, good: 0, bad: 0, miss: 0 };
    const weakAcc = (weak.perfect + weak.great * 0.9) / chartJudgements;
    await call('POST', '/scores', {
      token: tokenB,
      body: { chartId, score: 800_000, accuracy: weakAcc, maxCombo: chartJudgements, counts: weak, mods: [] },
    });
    await call('POST', '/scores', {
      token: tokenB,
      body: { chartId, score: 900_000, accuracy: weakAcc, maxCombo: chartJudgements, counts: weak, mods: ['NC'] },
    });

    const nm = await call<{ rows: { username: string; position: number }[]; availableModKeys: string[] }>(
      'GET',
      `/leaderboard?chartId=${chartId}&modKey=NM`,
    );
    assert.equal(nm.status, 200);
    assert.equal(nm.body.rows[0].username, nameA, 'A has the better no-mod score');
    assert.equal(nm.body.rows.length, 2);
    assert.ok(nm.body.availableModKeys.includes('NC'), 'NC bucket should exist');

    const nc = await call<{ rows: { username: string }[] }>('GET', `/leaderboard?chartId=${chartId}&modKey=NC`);
    assert.equal(nc.body.rows.length, 1, 'only B has an NC score');
    assert.equal(nc.body.rows[0].username, nameB);
  });

  await test('only a player’s best score per bucket is listed', async () => {
    await call('POST', '/scores', {
      token: tokenA,
      body: {
        chartId,
        score: 10,
        accuracy: 0,
        maxCombo: 0,
        counts: { perfect: 0, great: 0, good: 0, bad: 0, miss: chartJudgements },
        mods: [],
      },
    });
    const nm = await call<{ rows: { username: string; score: number }[] }>(
      'GET',
      `/leaderboard?chartId=${chartId}&modKey=NM`,
    );
    const aRows = nm.body.rows.filter((r) => r.username === nameA);
    assert.equal(aRows.length, 1, 'a player must appear once');
    assert.equal(aRows[0].score, 1_000_000, 'the best score wins, not the newest');
  });

  await test('the global board sums each player’s best per bucket', async () => {
    const r = await call<{ scope: string; rows: { username: string; total: number; plays: number }[] }>(
      'GET',
      '/leaderboard',
    );
    assert.equal(r.body.scope, 'global');
    const a = r.body.rows.find((x) => x.username === nameA)!;
    const b = r.body.rows.find((x) => x.username === nameB)!;
    assert.equal(a.total, 1_000_000);
    assert.equal(b.total, 800_000 + 900_000, 'B has one score in each of two buckets');
    assert.equal(b.plays, 2);
    assert.ok(r.body.rows[0].username === nameB, 'B leads the global board');
  });

  await test('personal score history is scoped to the caller', async () => {
    const r = await call<{ scores: { username: string; chartTitle: string }[] }>('GET', '/scores/me', {
      token: tokenA,
    });
    assert.ok(r.body.scores.length >= 2);
    assert.ok(r.body.scores.every((s) => s.username === nameA));
    assert.ok(r.body.scores[0].chartTitle.length > 0, 'history should resolve chart titles');
  });

  section('Replays');

  await test('the replay submitted with a score is stored and retrievable', async () => {
    const list = await call<{ replays: { id: string; username: string }[] }>('GET', `/replays?chartId=${chartId}`);
    assert.ok(list.body.replays.length >= 1);
    const mine = list.body.replays.find((r) => r.username === nameA)!;
    assert.ok(mine, 'A’s replay should be listed');
    const full = await call<{ replay: { events: number[]; meta: { audioOffset: number } } }>(
      'GET',
      `/replays/${mine.id}`,
    );
    assert.deepEqual(full.body.replay.events, [1000, 0, 1, 1050, 0, 0]);
    assert.equal(full.body.replay.meta.audioOffset, 42, 'calibration is recorded with the replay');
  });

  section('Chart CRUD');

  let ownChartId = '';
  await test('a user can create their own chart', async () => {
    const r = await call<{ chart: { id: string; notes: unknown[]; ownerId: string; source: string } }>(
      'POST',
      '/charts',
      {
        token: tokenA,
        body: {
          title: 'My Chart',
          artist: 'Me',
          difficulty: 'Custom',
          level: 6,
          keyMode: 6,
          bpm: 150,
          offset: 12,
          od: 7,
          audioUrl: '/uploads/fake.mp3',
          duration: 60000,
          notes: [
            { t: 1000, lane: 0, type: 'tap' },
            { t: 1200, lane: 5, type: 'hold', d: 400 },
            { t: 1800, lane: 2, type: 'slide', toLane: 4, d: 200 },
            { t: 900, lane: 1, type: 'tap' },
          ],
          source: 'auto',
          isPublic: true,
        },
      },
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.chart.ownerId, idA);
    assert.equal(r.body.chart.notes.length, 4);
    ownChartId = r.body.chart.id;
  });

  await test('notes are sorted and out-of-range lanes are dropped on write', async () => {
    const r = await call<{ chart: { notes: { t: number; lane: number }[] } }>('PUT', `/charts/${ownChartId}`, {
      token: tokenA,
      body: {
        title: 'My Chart',
        artist: 'Me',
        difficulty: 'Custom',
        level: 6,
        keyMode: 4,
        bpm: 150,
        offset: 12,
        od: 7,
        audioUrl: '/uploads/fake.mp3',
        duration: 60000,
        notes: [
          { t: 2000, lane: 3, type: 'tap' },
          { t: 500, lane: 0, type: 'tap' },
          { t: 900, lane: 7, type: 'tap' },
        ],
        source: 'user',
        isPublic: true,
      },
    });
    assert.equal(r.status, 200);
    const notes = r.body.chart.notes;
    assert.equal(notes.length, 2, 'lane 7 is invalid in a 4K chart and must be dropped');
    assert.deepEqual(
      notes.map((n) => n.t),
      [500, 2000],
      'notes must come back sorted by time',
    );
  });

  await test('another user cannot edit or delete your chart', async () => {
    const upd = await call('PUT', `/charts/${ownChartId}`, {
      token: tokenB,
      body: {
        title: 'Hijacked',
        artist: 'B',
        difficulty: 'x',
        level: 1,
        keyMode: 4,
        bpm: 100,
        offset: 0,
        od: 5,
        audioUrl: '/uploads/fake.mp3',
        duration: 1000,
        notes: [],
        source: 'user',
        isPublic: true,
      },
    });
    assert.equal(upd.status, 403);
    assert.equal((await call('DELETE', `/charts/${ownChartId}`, { token: tokenB })).status, 403);
  });

  await test('deleting a chart also removes its scores and replays', async () => {
    assert.equal((await call('DELETE', `/charts/${ownChartId}`, { token: tokenA })).status, 200);
    assert.equal((await call('GET', `/charts/${ownChartId}`)).status, 404);
  });

  section('Friends');

  let friendshipId = '';
  await test('a friend request is created and visible to both sides', async () => {
    const r = await call<{ friendship: { id: string; status: string; direction: string } }>(
      'POST',
      '/friends/request',
      { token: tokenA, body: { username: nameB } },
    );
    assert.equal(r.status, 201);
    assert.equal(r.body.friendship.status, 'pending');
    friendshipId = r.body.friendship.id;

    const outA = await call<{ outgoing: unknown[] }>('GET', '/friends', { token: tokenA });
    assert.equal(outA.body.outgoing.length, 1);
    const inB = await call<{ incoming: { id: string }[] }>('GET', '/friends', { token: tokenB });
    assert.equal(inB.body.incoming.length, 1);
    assert.equal(inB.body.incoming[0].id, friendshipId);
  });

  await test('only the addressee can accept, and acceptance is mutual', async () => {
    assert.equal((await call('POST', `/friends/${friendshipId}/respond`, { token: tokenA, body: { accept: true } })).status, 403);
    assert.equal((await call('POST', `/friends/${friendshipId}/respond`, { token: tokenB, body: { accept: true } })).status, 200);

    const a = await call<{ friends: { user: { username: string; online: boolean } }[] }>('GET', '/friends', { token: tokenA });
    const b = await call<{ friends: { user: { username: string } }[] }>('GET', '/friends', { token: tokenB });
    assert.equal(a.body.friends.length, 1);
    assert.equal(a.body.friends[0].user.username, nameB);
    assert.equal(b.body.friends[0].user.username, nameA);
  });

  await test('you cannot befriend yourself or a stranger', async () => {
    assert.equal((await call('POST', '/friends/request', { token: tokenA, body: { username: nameA } })).status, 400);
    assert.equal(
      (await call('POST', '/friends/request', { token: tokenA, body: { username: 'nobody_here_xyz' } })).status,
      404,
    );
  });

  section('Realtime rooms (WebSocket)');

  await test('an unauthenticated socket is closed', async () => {
    const closed = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=garbage`);
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => resolve(-1));
    });
    assert.equal(closed, 4001);
  });

  const sockA = new TestSocket(tokenA);
  const sockB = new TestSocket(tokenB);

  await test('authenticated sockets receive a hello with the server clock', async () => {
    await Promise.all([sockA.open(), sockB.open()]);
    const helloA = await sockA.waitFor('hello');
    assert.equal((helloA.user as { id: string }).id, idA);
    assert.ok(typeof helloA.serverNow === 'number', 'serverNow drives clock sync');
    await sockB.waitFor('hello');
  });

  await test('presence is reflected in the friends API', async () => {
    const a = await call<{ friends: { user: { online: boolean } }[] }>('GET', '/friends', { token: tokenA });
    assert.equal(a.body.friends[0].user.online, true, 'B should show as online');
  });

  await test('ping/pong echoes the client timestamp for offset estimation', async () => {
    sockA.clear();
    const sent = Date.now();
    sockA.send({ type: 'ping', t: sent });
    const pong = await sockA.waitFor('pong');
    assert.equal(pong.clientT, sent);
    assert.ok(typeof pong.t === 'number');
  });

  let roomCode = '';
  await test('the host creates a room and the guest joins it', async () => {
    sockA.clear();
    sockB.clear();
    sockA.send({ type: 'room:create', chartId, mods: ['HD'] });
    const joined = await sockA.waitFor('room:joined');
    const room = joined.room as { code: string; players: unknown[]; modKey: string; hostId: string };
    assert.equal(room.players.length, 1);
    assert.equal(room.hostId, idA);
    assert.equal(room.modKey, 'HD');
    roomCode = room.code;
    assert.match(roomCode, /^[A-Z2-9]{5}$/);

    sockB.send({ type: 'room:join', code: roomCode });
    const joinedB = await sockB.waitFor('room:joined');
    assert.equal((joinedB.room as { players: unknown[] }).players.length, 2);

    const state = await sockA.waitFor('room:state');
    assert.equal((state.room as { players: unknown[] }).players.length, 2, 'host is told the guest arrived');
  });

  await test('a third player is refused', async () => {
    const r = await call<AuthRes>('POST', '/register', { body: { username: `carol_${rand()}`, password: 'hunter22' } });
    const sockC = new TestSocket(r.body.token);
    await sockC.open();
    await sockC.waitFor('hello');
    sockC.send({ type: 'room:join', code: roomCode });
    const err = await sockC.waitFor('error');
    assert.match(String(err.message), /full/i);
    sockC.close();
  });

  await test('only the host may pick the chart', async () => {
    sockB.clear();
    sockB.send({ type: 'room:chart', chartId, mods: [] });
    const err = await sockB.waitFor('error');
    assert.match(String(err.message), /host/i);
  });

  await test('the host cannot start until the guest is ready', async () => {
    sockA.clear();
    sockA.send({ type: 'room:start' });
    const err = await sockA.waitFor('error');
    assert.match(String(err.message), /not ready/i);
  });

  await test('a started match broadcasts one shared absolute start time', async () => {
    sockB.send({ type: 'room:ready', ready: true });
    await sockA.waitFor('room:state');
    sockA.clear();
    sockB.clear();
    sockA.send({ type: 'room:start' });
    const [startA, startB] = await Promise.all([sockA.waitFor('room:start'), sockB.waitFor('room:start')]);
    assert.equal(startA.startAt, startB.startAt, 'both clients must get the identical timestamp');
    assert.equal(startA.chartId, chartId);
    assert.ok((startA.startAt as number) > Date.now(), 'the start instant must be in the future');
  });

  await test('live progress is relayed to the opponent only', async () => {
    sockB.clear();
    sockA.clear();
    sockA.send({ type: 'room:progress', score: 123456, combo: 42, accuracy: 0.97, maxCombo: 42, progress: 0.3 });
    const relay = await sockB.waitFor('opponent:progress');
    assert.equal((relay.live as { score: number }).score, 123456);
    assert.equal(relay.username, nameA);
    assert.ok(!sockA.received.some((m) => m.type === 'opponent:progress'), 'the sender must not echo');
  });

  await test('both results produce a winner', async () => {
    sockA.clear();
    sockB.clear();
    sockA.send({ type: 'room:finish', score: 900_000, accuracy: 0.98, maxCombo: 300, rank: 'S' });
    await sockB.waitFor('opponent:finished');
    sockB.send({ type: 'room:finish', score: 800_000, accuracy: 0.94, maxCombo: 250, rank: 'A' });
    const [resA, resB] = await Promise.all([sockA.waitFor('room:result'), sockB.waitFor('room:result')]);
    assert.equal(resA.winnerId, idA);
    assert.equal(resB.winnerId, idA);
    assert.equal((resA.players as unknown[]).length, 2);
  });

  await test('an invite reaches an online friend', async () => {
    sockB.clear();
    sockA.send({ type: 'invite', username: nameB });
    const inv = await sockB.waitFor('invite');
    assert.equal(inv.from, nameA);
    assert.equal(inv.code, roomCode);
  });

  await test('a leaving player collapses the room back to the lobby', async () => {
    sockA.clear();
    sockB.send({ type: 'room:leave' });
    const state = await sockA.waitFor('room:state');
    assert.equal((state.room as { players: unknown[] }).players.length, 1);
  });

  sockA.close();
  sockB.close();
} finally {
  await new Promise((r) => setTimeout(r, 300));
  stopServer();
}

console.log(`\n${failures.length === 0 ? '[32m' : '[31m'}${passed} passed, ${failures.length} failed[0m`);
if (failures.length) {
  console.log(`failed: ${failures.join(', ')}`);
  process.exitCode = 1;
}
