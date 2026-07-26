import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { getToken, type RoomPlayerView, type RoomView } from '@/api/client';

export interface InviteMessage {
  from: string;
  code: string;
  chartTitle: string | null;
  at: number;
}

export interface BattleResult {
  winnerId: string | null;
  players: { userId: string; username: string; score: number; accuracy: number; maxCombo: number; rank: string }[];
}

/**
 * WebSocket client for presence, invites and 1v1 rooms.
 *
 * Also keeps a running estimate of the offset between this machine's clock and the
 * server's (NTP-style, from ping round trips) so `room.startAt` — an absolute server
 * timestamp — can be converted into a local AudioContext time. That is what makes both
 * players' audio actually begin on the same instant instead of "roughly now".
 */
export const useRealtime = defineStore('realtime', () => {
  const socket = shallowRef<WebSocket | null>(null);
  const connected = ref(false);
  const room = ref<RoomView | null>(null);
  const opponentLive = ref<RoomPlayerView['live'] | null>(null);
  const opponentName = ref<string | null>(null);
  const battleResult = ref<BattleResult | null>(null);
  const invites = ref<InviteMessage[]>([]);
  const lastError = ref<string | null>(null);
  const notice = ref<string | null>(null);
  const selfId = ref<string | null>(null);

  /** serverNow - localNow, ms */
  const clockOffset = ref(0);
  const roundTrip = ref(0);

  let pingTimer: number | null = null;
  let reconnectTimer: number | null = null;
  let intentionalClose = false;

  const inRoom = computed(() => room.value !== null);
  const opponent = computed<RoomPlayerView | null>(() => {
    if (!room.value || !selfId.value) return null;
    return room.value.players.find((p) => p.userId !== selfId.value) ?? null;
  });
  const self = computed<RoomPlayerView | null>(() => {
    if (!room.value || !selfId.value) return null;
    return room.value.players.find((p) => p.userId === selfId.value) ?? null;
  });
  const isHost = computed(() => !!room.value && room.value.hostId === selfId.value);

  function send(msg: Record<string, unknown>): void {
    const ws = socket.value;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function connect(): void {
    const token = getToken();
    if (!token) {
      lastError.value = '联机功能需要登录';
      return;
    }
    if (socket.value && (socket.value.readyState === WebSocket.OPEN || socket.value.readyState === WebSocket.CONNECTING)) {
      return;
    }
    intentionalClose = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    socket.value = ws;

    ws.onopen = () => {
      connected.value = true;
      lastError.value = null;
      ping();
      pingTimer = window.setInterval(ping, 5000);
    };

    ws.onclose = () => {
      connected.value = false;
      room.value = null;
      if (pingTimer) window.clearInterval(pingTimer);
      pingTimer = null;
      if (!intentionalClose) {
        // Simple linear backoff; the server also reaps dead sockets every 15 s.
        reconnectTimer = window.setTimeout(() => connect(), 2500);
      }
    };

    ws.onerror = () => {
      lastError.value = '实时连接出错';
    };

    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(ev.data as string);
      } catch {
        return;
      }
      handle(msg);
    };
  }

  function ping(): void {
    send({ type: 'ping', t: Date.now() });
  }

  function handle(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'hello':
        selfId.value = ((msg.user as { id?: string } | undefined)?.id) ?? null;
        break;
      case 'pong': {
        const clientT = Number(msg.clientT ?? 0);
        const serverT = Number(msg.t ?? 0);
        if (clientT) {
          const now = Date.now();
          const rtt = now - clientT;
          roundTrip.value = rtt;
          // Assume symmetric latency: the server's timestamp corresponds to the midpoint.
          clockOffset.value = serverT - (clientT + rtt / 2);
        }
        break;
      }
      case 'room:joined':
        room.value = msg.room as RoomView;
        battleResult.value = null;
        notice.value = `已进入房间 ${(msg.room as RoomView).code}`;
        break;
      case 'room:state':
        room.value = msg.room as RoomView;
        break;
      case 'room:left':
        room.value = null;
        opponentLive.value = null;
        break;
      case 'room:start':
        // startAt is an absolute server timestamp; PlayView converts it via serverToLocal().
        if (room.value) {
          room.value.phase = 'countdown';
          room.value.startAt = Number(msg.startAt);
        }
        break;
      case 'room:aborted':
        notice.value = `对局中断：${String(msg.reason ?? '')}`;
        opponentLive.value = null;
        break;
      case 'opponent:progress':
        opponentName.value = String(msg.username ?? '');
        opponentLive.value = msg.live as RoomPlayerView['live'];
        break;
      case 'opponent:finished':
        notice.value = '对手已完成';
        break;
      case 'room:result':
        battleResult.value = { winnerId: (msg.winnerId as string) ?? null, players: msg.players as BattleResult['players'] };
        break;
      case 'invite':
        invites.value = [
          { from: String(msg.from), code: String(msg.code), chartTitle: (msg.chartTitle as string) ?? null, at: Date.now() },
          ...invites.value,
        ].slice(0, 6);
        break;
      case 'invite:sent':
        notice.value = `邀请已发送给 ${String(msg.to)}`;
        break;
      case 'error':
        lastError.value = String(msg.message ?? '未知错误');
        break;
    }
  }

  /** Convert an absolute server timestamp into this machine's Date.now() timebase. */
  function serverToLocal(serverMs: number): number {
    return serverMs - clockOffset.value;
  }

  function disconnect(): void {
    intentionalClose = true;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    if (pingTimer) window.clearInterval(pingTimer);
    socket.value?.close();
    socket.value = null;
    connected.value = false;
    room.value = null;
  }

  return {
    connected,
    room,
    inRoom,
    self,
    opponent,
    isHost,
    opponentLive,
    opponentName,
    battleResult,
    invites,
    lastError,
    notice,
    selfId,
    clockOffset,
    roundTrip,
    connect,
    disconnect,
    serverToLocal,
    createRoom: (chartId?: string, mods: string[] = []) => send({ type: 'room:create', chartId, mods }),
    joinRoom: (code: string) => send({ type: 'room:join', code: code.trim().toUpperCase() }),
    leaveRoom: () => send({ type: 'room:leave' }),
    setRoomChart: (chartId: string, mods: string[]) => send({ type: 'room:chart', chartId, mods }),
    setReady: (ready: boolean) => send({ type: 'room:ready', ready }),
    startMatch: () => send({ type: 'room:start' }),
    rematch: () => send({ type: 'room:rematch' }),
    reportProgress: (p: { score: number; combo: number; accuracy: number; maxCombo: number; progress: number; judgement?: string }) =>
      send({ type: 'room:progress', ...p }),
    reportFinish: (p: { score: number; accuracy: number; maxCombo: number; rank: string }) =>
      send({ type: 'room:finish', ...p }),
    invite: (username: string) => send({ type: 'invite', username }),
  };
});
