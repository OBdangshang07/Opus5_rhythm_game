import type { WebSocket } from 'ws';

/** userId -> live sockets. A user may have several tabs open. */
const sockets = new Map<string, Set<WebSocket>>();

export function addPresence(userId: string, ws: WebSocket): void {
  const set = sockets.get(userId) ?? new Set<WebSocket>();
  set.add(ws);
  sockets.set(userId, set);
}

export function removePresence(userId: string, ws: WebSocket): void {
  const set = sockets.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) sockets.delete(userId);
}

export function isOnline(userId: string): boolean {
  return sockets.has(userId);
}

export function socketsOf(userId: string): WebSocket[] {
  return [...(sockets.get(userId) ?? [])];
}

export function onlineCount(): number {
  return sockets.size;
}
