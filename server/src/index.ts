import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { config, UPLOAD_DIR } from './config.js';
import { db } from './db/store.js';
import { seedBuiltins } from './db/seed.js';
import { errorHandler } from './middleware/error.js';
import { authRouter } from './routes/auth.js';
import { chartRouter } from './routes/charts.js';
import { scoreRouter } from './routes/scores.js';
import { replayRouter } from './routes/replays.js';
import { friendRouter } from './routes/friends.js';
import { attachRealtime, roomList } from './realtime/rooms.js';
import { onlineCount } from './realtime/presence.js';

seedBuiltins();

const app = express();
app.disable('x-powered-by');

const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin request, curl, or a native client
  if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) return true;
  return config.allowAnyLoopbackOrigin && LOOPBACK.test(origin);
}

// Rejecting by throwing turns every disallowed request into an opaque 500; instead the
// cors middleware simply omits the headers and the guard below explains what happened.
app.use(cors({ origin: (origin, cb) => cb(null, isAllowedOrigin(origin)), credentials: false }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    res.status(403).json({
      error: `origin ${origin} is not allowed — add it to the CORS_ORIGINS environment variable`,
    });
    return;
  }
  next();
});
app.use(express.json({ limit: '12mb' }));

/* uploaded audio — long-lived because filenames are content-addressed uuids */
app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    maxAge: '30d',
    immutable: true,
    setHeaders: (res) => res.setHeader('Accept-Ranges', 'bytes'),
  }),
);

const api = express.Router();
api.get('/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime(), online: onlineCount(), ...db.stats() });
});
api.get('/rooms', (_req, res) => {
  res.json({ rooms: roomList() });
});
api.use(authRouter);
api.use(chartRouter);
api.use(scoreRouter);
api.use(replayRouter);
api.use(friendRouter);
app.use('/api', api);

/* production: serve the built SPA */
if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist));
  app.get(/^(?!\/api|\/uploads|\/ws).*/, (_req, res) => {
    res.sendFile(path.join(config.clientDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res
      .type('text/plain')
      .send('NeonBeat API is running.\nClient dev server: http://localhost:5173\nAPI: /api/health');
  });
}

app.use(errorHandler);

const server = http.createServer(app);
attachRealtime(server);

server.listen(config.port, config.host, () => {
  console.log(`\n  NeonBeat server`);
  console.log(`  ├─ REST      http://localhost:${config.port}/api`);
  console.log(`  ├─ WebSocket ws://localhost:${config.port}/ws?token=<jwt>`);
  console.log(`  ├─ uploads   ${UPLOAD_DIR}`);
  console.log(`  └─ db        ${JSON.stringify(db.stats())}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\n[server] ${sig} received, flushing database…`);
    db.flushSync();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
  });
}
