<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, ApiError, type ChartSummary, type FriendEntry } from '@/api/client';
import ModSelector from '@/components/ModSelector.vue';
import { type ModId } from '@/core/game/Mods';
import { useSession } from '@/stores/session';
import { useRealtime } from '@/stores/realtime';
import { useGameStore } from '@/stores/game';
import { RANK_COLORS, type Rank } from '@/core/game/Scoring';

const session = useSession();
const realtime = useRealtime();
const game = useGameStore();
const router = useRouter();

const friends = ref<FriendEntry[]>([]);
const incoming = ref<FriendEntry[]>([]);
const outgoing = ref<FriendEntry[]>([]);
const addName = ref('');
const joinCode = ref('');
const charts = ref<ChartSummary[]>([]);
const pickChartId = ref<string>('');
const roomMods = ref<ModId[]>([]);
const err = ref<string | null>(null);
const busy = ref(false);

const room = computed(() => realtime.room);
const opponent = computed(() => realtime.opponent);
const me = computed(() => realtime.self);

async function loadFriends() {
  if (!session.isLoggedIn) return;
  try {
    const res = await api.friends();
    friends.value = res.friends;
    incoming.value = res.incoming;
    outgoing.value = res.outgoing;
  } catch (e) {
    err.value = (e as Error).message;
  }
}

async function loadCharts() {
  try {
    charts.value = (await api.charts()).charts;
    if (!pickChartId.value && charts.value.length) pickChartId.value = charts.value[0].id;
  } catch {
    charts.value = [];
  }
}

onMounted(async () => {
  if (session.isLoggedIn) realtime.connect();
  await Promise.all([loadFriends(), loadCharts()]);
});

async function addFriend() {
  err.value = null;
  busy.value = true;
  try {
    await api.addFriend(addName.value.trim());
    addName.value = '';
    await loadFriends();
  } catch (e) {
    err.value = e instanceof ApiError ? e.message : (e as Error).message;
  } finally {
    busy.value = false;
  }
}

async function respond(id: string, accept: boolean) {
  await api.respondFriend(id, accept).catch((e) => (err.value = (e as Error).message));
  await loadFriends();
}

async function remove(id: string) {
  await api.removeFriend(id).catch((e) => (err.value = (e as Error).message));
  await loadFriends();
}

/* --------------------------------- rooms --------------------------------- */

function createRoom() {
  realtime.createRoom(pickChartId.value || undefined, roomMods.value);
}

function pickChart() {
  if (!pickChartId.value) return;
  realtime.setRoomChart(pickChartId.value, roomMods.value);
}

/**
 * When the host starts, the server broadcasts an absolute timestamp. Both clients
 * navigate into PlayView which converts it into its own AudioContext clock, so the
 * two audio streams begin on the same instant rather than "whenever the page loaded".
 */
watch(
  () => [room.value?.phase, room.value?.startAt] as const,
  async ([phase, startAt]) => {
    if (phase !== 'countdown' || !startAt || !room.value?.chart) return;
    busy.value = true;
    try {
      const { chart } = await api.chart(room.value.chart.id);
      game.setChart(chart);
      game.mods = (room.value.mods ?? []) as ModId[];
      game.autoplay = false;
      game.replay = null;
      game.setLocalBuffer(null, null);
      game.battleRoom = room.value.code;
      game.battleStartAt = startAt;
      await router.push('/play');
    } catch (e) {
      err.value = (e as Error).message;
    } finally {
      busy.value = false;
    }
  },
);

const selectedChart = computed(() => charts.value.find((c) => c.id === pickChartId.value) ?? null);
const bothReady = computed(
  () => !!room.value && room.value.players.length === 2 && room.value.players.every((p) => p.ready || p.isHost),
);
</script>

<template>
  <div class="page">
    <header>
      <div>
        <span class="nb-eyebrow">联机</span>
        <h1>好友 / 实时对战</h1>
      </div>
      <span class="nb-chip"><i class="dot" :class="{ on: realtime.connected }" />{{ realtime.connected ? 'WebSocket 已连接' : '未连接' }}</span>
    </header>

    <div v-if="!session.isLoggedIn" class="nb-panel gate">
      <p>好友与实时对战需要账号。</p>
      <RouterLink to="/auth" class="nb-btn primary">登录 / 注册</RouterLink>
    </div>

    <template v-else>
      <p v-if="err" class="err">{{ err }}</p>
      <p v-if="realtime.lastError" class="err">{{ realtime.lastError }}</p>
      <p v-if="realtime.notice" class="ok">{{ realtime.notice }}</p>

      <div class="cols">
        <!-- --------------------------- friends --------------------------- -->
        <section class="nb-panel block">
          <h3>好友</h3>
          <form class="add" @submit.prevent="addFriend()">
            <input v-model="addName" class="nb-input" placeholder="输入用户名添加好友" />
            <button class="nb-btn sm primary" :disabled="busy || !addName.trim()">添加</button>
          </form>

          <div v-if="incoming.length" class="sub">
            <span class="nb-label">收到的请求</span>
            <div v-for="f in incoming" :key="f.id" class="frow">
              <span class="fname">{{ f.user.username }}</span>
              <button class="nb-btn sm primary" @click="respond(f.id, true)">接受</button>
              <button class="nb-btn sm ghost" @click="respond(f.id, false)">拒绝</button>
            </div>
          </div>

          <div v-if="outgoing.length" class="sub">
            <span class="nb-label">已发送</span>
            <div v-for="f in outgoing" :key="f.id" class="frow">
              <span class="fname">{{ f.user.username }}</span>
              <span class="pending">等待确认</span>
              <button class="nb-btn sm ghost" @click="remove(f.id)">撤回</button>
            </div>
          </div>

          <div class="sub">
            <span class="nb-label">好友列表 ({{ friends.length }})</span>
            <p v-if="!friends.length" class="muted">还没有好友。</p>
            <div v-for="f in friends" :key="f.id" class="frow">
              <i class="dot" :class="{ on: f.user.online }" />
              <span class="fname">{{ f.user.username }}</span>
              <span v-if="f.user.stats" class="fstat mono">{{ f.user.stats.playCount }} 局</span>
              <button
                class="nb-btn sm"
                :disabled="!room || !f.user.online"
                :title="!room ? '先创建房间' : !f.user.online ? '对方不在线' : '发送对战邀请'"
                @click="realtime.invite(f.user.username)"
              >
                邀请
              </button>
              <button class="nb-btn sm ghost" @click="remove(f.id)">删除</button>
            </div>
          </div>
        </section>

        <!-- ---------------------------- room ---------------------------- -->
        <section class="nb-panel block">
          <h3>对战房间</h3>

          <template v-if="!room">
            <label class="f">
              <span class="nb-label">选择谱面</span>
              <select v-model="pickChartId" class="nb-select">
                <option v-for="c in charts" :key="c.id" :value="c.id">
                  {{ c.title }} — {{ c.difficulty }} · {{ c.keyMode }}K
                </option>
              </select>
            </label>
            <div class="mods-wrap"><ModSelector v-model="roomMods" compact /></div>
            <div class="row">
              <button class="nb-btn primary" :disabled="!realtime.connected" @click="createRoom()">创建房间</button>
            </div>
            <form class="row" @submit.prevent="realtime.joinRoom(joinCode)">
              <input v-model="joinCode" class="nb-input" placeholder="房间码 (5 位)" maxlength="5" style="max-width: 160px" />
              <button class="nb-btn" :disabled="!joinCode.trim()">加入</button>
            </form>
          </template>

          <template v-else>
            <div class="roomhead">
              <div>
                <span class="nb-label">房间码</span>
                <b class="code mono">{{ room.code }}</b>
              </div>
              <span class="nb-chip">{{
                room.phase === 'lobby' ? '等待中' : room.phase === 'countdown' ? '即将开始' : room.phase === 'playing' ? '进行中' : '已结束'
              }}</span>
              <button class="nb-btn sm ghost" @click="realtime.leaveRoom()">离开</button>
            </div>

            <div class="players">
              <div v-for="p in room.players" :key="p.userId" class="player" :class="{ self: p.userId === realtime.selfId }">
                <div class="ptop">
                  <b>{{ p.username }}</b>
                  <span v-if="p.isHost" class="nb-chip">房主</span>
                  <span class="nb-chip" :class="{ rdy: p.ready }">{{ p.ready ? '准备完毕' : '未准备' }}</span>
                </div>
                <div v-if="p.result" class="pres">
                  <span :style="{ color: RANK_COLORS[p.result.rank as Rank] }">{{ p.result.rank }}</span>
                  <span class="mono">{{ p.result.score.toLocaleString() }}</span>
                  <span class="mono">{{ (p.result.accuracy * 100).toFixed(2) }}%</span>
                </div>
                <div v-else class="plive mono">
                  {{ p.live.score.toLocaleString() }} · {{ p.live.combo }} combo
                </div>
              </div>
              <p v-if="room.players.length < 2" class="muted">
                等待对手加入。把房间码 <b class="mono">{{ room.code }}</b> 发给朋友，或从左侧好友列表点“邀请”。
              </p>
            </div>

            <div class="chartpick">
              <span class="nb-label">当前谱面</span>
              <p v-if="room.chart" class="cinfo">
                {{ room.chart.title }} — {{ room.chart.difficulty }} · {{ room.chart.keyMode }}K ·
                {{ room.chart.noteCount }} 键 · {{ room.modKey }}
              </p>
              <p v-else class="muted">房主尚未选曲。</p>

              <template v-if="realtime.isHost && room.phase === 'lobby'">
                <select v-model="pickChartId" class="nb-select">
                  <option v-for="c in charts" :key="c.id" :value="c.id">
                    {{ c.title }} — {{ c.difficulty }} · {{ c.keyMode }}K
                  </option>
                </select>
                <div class="mods-wrap"><ModSelector v-model="roomMods" compact /></div>
                <button class="nb-btn sm" :disabled="!pickChartId" @click="pickChart()">设为本局谱面</button>
              </template>
            </div>

            <div class="row">
              <button
                v-if="!realtime.isHost"
                class="nb-btn"
                :class="{ primary: !me?.ready }"
                :disabled="room.phase !== 'lobby'"
                @click="realtime.setReady(!me?.ready)"
              >
                {{ me?.ready ? '取消准备' : '准备' }}
              </button>
              <button
                v-if="realtime.isHost"
                class="nb-btn primary"
                :disabled="room.phase !== 'lobby' || !room.chart || !bothReady"
                @click="realtime.startMatch()"
              >
                开始对局
              </button>
              <button v-if="room.phase === 'finished'" class="nb-btn" @click="realtime.rematch()">再来一局</button>
            </div>

            <div v-if="realtime.battleResult" class="result">
              <span class="nb-label">对局结果</span>
              <p class="winner">
                {{
                  realtime.battleResult.winnerId === null
                    ? '平局'
                    : realtime.battleResult.winnerId === realtime.selfId
                      ? '你赢了 🎉'
                      : '对手获胜'
                }}
              </p>
              <div v-for="p in realtime.battleResult.players" :key="p.userId" class="rrow">
                <b>{{ p.username }}</b>
                <span :style="{ color: RANK_COLORS[p.rank as Rank] }">{{ p.rank }}</span>
                <span class="mono">{{ p.score.toLocaleString() }}</span>
                <span class="mono">{{ (p.accuracy * 100).toFixed(2) }}%</span>
                <span class="mono">{{ p.maxCombo }} combo</span>
              </div>
            </div>
          </template>

          <p v-if="selectedChart && !room" class="muted small">
            对战使用与单人相同的判定与计分，双方比分通过 WebSocket 每 250ms 同步一次；
            开始时刻由服务器下发绝对时间戳，客户端换算到本地 AudioContext 时钟后同时起跑。
          </p>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  margin: 0 auto;
  padding: 26px 22px 60px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
h1 {
  margin: 4px 0 0;
  font-size: 28px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--red);
  flex: 0 0 auto;
}
.dot.on {
  background: var(--green);
  box-shadow: 0 0 8px var(--green);
}

.gate {
  padding: 34px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}
.cols {
  display: grid;
  grid-template-columns: 1fr 1.1fr;
  gap: 14px;
  align-items: start;
}
.block {
  padding: 18px;
}
.block h3 {
  margin: 0 0 14px;
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
}

.add {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}
.sub {
  margin-bottom: 16px;
}
.frow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  font-size: 13px;
}
.fname {
  flex: 1;
  font-weight: 600;
}
.fstat,
.pending {
  color: var(--text-3);
  font-size: 11px;
}
.muted {
  color: var(--text-3);
  font-size: 12.5px;
  margin: 6px 0 0;
  line-height: 1.7;
}
.muted.small {
  font-size: 11.5px;
  margin-top: 14px;
}

.f {
  display: flex;
  flex-direction: column;
  margin-bottom: 12px;
}
.mods-wrap {
  margin-bottom: 12px;
}
.row {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
  align-items: center;
}

.roomhead {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.code {
  font-size: 24px;
  letter-spacing: 0.18em;
  color: var(--cyan);
}
.players {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 14px;
}
.player {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--stroke);
  background: rgba(255, 255, 255, 0.03);
}
.player.self {
  border-color: rgba(69, 224, 255, 0.45);
  background: rgba(69, 224, 255, 0.08);
}
.ptop {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
}
.nb-chip.rdy {
  color: var(--green);
  border-color: rgba(107, 255, 176, 0.4);
}
.plive,
.pres {
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-2);
  display: flex;
  gap: 12px;
}
.pres span:first-child {
  font-weight: 900;
}

.chartpick {
  padding: 12px 0;
  border-top: 1px solid var(--stroke);
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.cinfo {
  margin: 0;
  font-size: 13px;
}

.result {
  padding-top: 12px;
  border-top: 1px solid var(--stroke);
}
.winner {
  margin: 6px 0 10px;
  font-size: 17px;
  font-weight: 800;
}
.rrow {
  display: flex;
  gap: 14px;
  font-size: 12.5px;
  padding: 4px 0;
}
.rrow b {
  min-width: 90px;
}

.err {
  margin: 0;
  color: var(--red);
  font-size: 12.5px;
}
.ok {
  margin: 0;
  color: var(--green);
  font-size: 12.5px;
}

@media (max-width: 900px) {
  .cols {
    grid-template-columns: 1fr;
  }
}
</style>
