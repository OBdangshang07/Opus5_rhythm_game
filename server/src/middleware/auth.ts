import type { NextFunction, Request, Response } from 'express';
import { db } from '../db/store.js';
import type { User } from '../db/schema.js';
import { verifyToken } from '../util/jwt.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

function extract(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  const q = req.query.token;
  if (typeof q === 'string' && q) return q;
  return null;
}

/** Attaches req.user when a valid token is present, but never rejects. */
export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extract(req);
  if (token) {
    const payload = verifyToken(token);
    if (payload) req.user = db.users.findById(payload.sub);
  }
  next();
}

/** Rejects with 401 unless a valid token maps to an existing user. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extract(req);
  if (!token) {
    res.status(401).json({ error: 'authentication required' });
    return;
  }
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'invalid or expired token' });
    return;
  }
  const user = db.users.findById(payload.sub);
  if (!user) {
    res.status(401).json({ error: 'user no longer exists' });
    return;
  }
  req.user = user;
  next();
}
