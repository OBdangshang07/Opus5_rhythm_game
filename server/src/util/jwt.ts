import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export interface TokenPayload {
  sub: string;
  username: string;
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    if (typeof decoded === 'string') return null;
    const { sub, username } = decoded as jwt.JwtPayload & { username?: string };
    if (typeof sub !== 'string' || typeof username !== 'string') return null;
    return { sub, username };
  } catch {
    return null;
  }
}
