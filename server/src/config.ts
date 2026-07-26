import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** server/ root (works both from src/ under tsx and dist/ after build) */
export const SERVER_ROOT = path.resolve(__dirname, '..');

/** Override with NEONBEAT_DATA_DIR to point at a volume in production (or a scratch dir in tests). */
export const DATA_DIR = process.env.NEONBEAT_DATA_DIR
  ? path.resolve(process.env.NEONBEAT_DATA_DIR)
  : path.join(SERVER_ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const DB_FILE = path.join(DATA_DIR, 'db.json');

for (const dir of [DATA_DIR, UPLOAD_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '0.0.0.0',
  /** Override in production: NEONBEAT_JWT_SECRET=... */
  jwtSecret: process.env.NEONBEAT_JWT_SECRET ?? 'neonbeat-dev-secret-change-me',
  jwtExpiresIn: '30d',
  /** Max uploaded audio size (bytes) */
  maxAudioBytes: Number(process.env.MAX_AUDIO_MB ?? 30) * 1024 * 1024,
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  /**
   * When CORS_ORIGINS is not set we additionally accept any loopback port, because the
   * Vite dev server silently moves off 5173 whenever it is taken. Setting CORS_ORIGINS
   * explicitly (as a deployment should) switches to a strict allowlist.
   */
  allowAnyLoopbackOrigin: !process.env.CORS_ORIGINS,
  /** Serve the built client from client/dist when it exists */
  clientDist: path.resolve(SERVER_ROOT, '..', 'client', 'dist'),
} as const;
