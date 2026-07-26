<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, ApiError, type ChartSummary, type ReplaySummary, type ScoreRow } from '@/api/client';
import CoverArt from '@/components/CoverArt.vue';
import ModSelector from '@/components/ModSelector.vue';
import { modKeyOf, type ModId } from '@/core/game/Mods';
import { windowsFor } from '@/core/game/Judge';
import { RANK_COLORS, type Rank } from '@/core/game/Scoring';
import { useGameStore } from '@/stores/game';
import { useSession } from '@/stores/session';
import { KEY_MODES, type KeyMode } from '@/core/types';

const router = useRouter();
const game = useGameStore();
const session = useSession();

const charts = ref<ChartSummary[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const search = ref('');
const keyFilter = ref<KeyMode | 0>(0);
const sourceFilter = ref<'' | 'builtin' | 'user' | 'auto'>('');
const selectedId = ref<string | null>(null);
const mods = ref<ModId[]>([...(game.mods as ModId[])]);
const board = ref<ScoreRow[]>([]);
const replays = ref<ReplaySummary[]>([]);
const busy = ref(false);

const selected = computed(() => charts.value.find((c) => c.id === selectedId.value) ?? null);
const windows = computed(() => (selected.value ? windowsFor(selected.value.od) : null));

const filtered = computed(() =>
  charts.value.filter((c) => {
    if (keyFilter.value && c.keyMode !== keyFilter.value) return false;
    if (sourceFilter.value && c.source !== sourceFilter.value) return false;
    const q = search.value.trim().toLowerCase();
    if (q && !`${c.title} ${c.artist} ${c.difficulty}`.toLowerCase().includes(q)) return false;
    return true;
  }),
);

/** Group by song so every difficulty of a track sits under one cover. */
const grouped = computed(() => {
  const map = new Map<string, { title: string; artist: string; bpm: number; list: ChartSummary[] }>();
  for (const c of filtered.value) {
    const key = `${c.title} ${c.artist}`;
    const group = map.get(key);
    if (group) group.list.push(c);
    else map.set(key, { title: c.title, artist: c.artist, bpm: c.bpm, list: [c] });
  }
  for (const group of map.values()) group.list.sort((a, b) => a.level - b.level || a.keyMode - b.keyMode);
  return [...map.values()].sort((a, b) => a.bpm - b.bpm);
});

/** Level colour ramp — the same language across list, detail and pills. */
function levelColor(level: number): string {
  if (level <= 3) return 'var(--green)';
  if (level <= 6) return 'var(--cyan)';
  if (level <= 9) return 'var(--violet)';
  if (level <= 12) return 'var(--magenta)';
  return 'var(--red)';
}

async function load() {
  loading.value = true;
  error.value = null;
  try {
    const { charts: list } = await api.charts();
    charts.value = list;
    if (!selectedId.value && list.length) {
      // Land on the gentlest chart so a first-time player is not thrown at Insane.
      selectedId.value = [...list].sort((a, b) => a.level - b.level)[0].id;
    }
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : (err as Error).message;
  } finally {
    loading.value = false;
  }
}

async function loadBoard() {
  const chart = selected.value;
  if (!chart) return;
  board.value = [];
  replays.value = [];
  try {
    const res = await api.leaderboard({ chartId: chart.id, modKey: modKeyOf(mods.value), limit: 8 });
    board.value = (res.rows as ScoreRow[]) ?? [];
  } catch {
    board.value = [];
  }
  try {
    replays.value = (await api.replays({ chartId: chart.id })).replays.slice(0, 5);
  } catch {
    replays.value = [];
  }
}

onMounted(load);
watch([selectedId, mods], loadBoard, { deep: true });
watch(mods, (m) => (game.mods = [...m]), { deep: true });

async function play(opts: { autoplay?: boolean } = {}) {
  const summary = selected.value;
  if (!summary) return;
  busy.value = true;
  error.value = null;
  try {
    const { chart } = await api.chart(summary.id);
    game.setChart(chart);
    game.mods = [...mods.value];
    game.autoplay = !!opts.autoplay;
    game.replay = null;
    game.setLocalBuffer(null, null);
    game.clearBattle();
    await router.push('/play');
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : (err as Error).message;
  } finally {
    busy.value = false;
  }
}

async function watchReplay(id: string) {
  const summary = selected.value;
  if (!summary) return;
  busy.value = true;
  try {
    const [{ chart }, { replay }] = await Promise.all([api.chart(summary.id), api.replay(id)]);
    game.setChart(chart);
    game.mods = replay.meta.mods as ModId[];
    game.autoplay = false;
    game.replay = {
      events: replay.events,
      meta: {
        username: replay.username,
        score: replay.meta.score,
        accuracy: replay.meta.accuracy,
        mods: replay.meta.mods,
        maxCombo: replay.meta.maxCombo,
      },
    };
    game.setLocalBuffer(null, null);
    game.clearBattle();
    await router.push('/play');
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : (err as Error).message;
  } finally {
    busy.value = false;
  }
}

const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
</script>

<template>
  <div class="page">
    <!-- ------------------------------ song list ----------------------------- -->
    <aside class="list nb-panel">
      <div class="filters">
        <input v-model="search" class="nb-input" placeholder="搜索标题 / 曲师 / 难度" />
        <div class="chips">
          <button class="nb-btn sm" :class="{ on: keyFilter === 0 }" @click="keyFilter = 0">全部</button>
          <button
            v-for="k in KEY_MODES"
            :key="k"
            class="nb-btn sm"
            :class="{ on: keyFilter === k }"
            @click="keyFilter = k"
          >
            {{ k }}K
          </button>
          <span class="spacer" />
          <button class="nb-btn sm" :class="{ on: sourceFilter === '' }" @click="sourceFilter = ''">全部来源</button>
          <button class="nb-btn sm" :class="{ on: sourceFilter === 'builtin' }" @click="sourceFilter = 'builtin'">内置</button>
          <button class="nb-btn sm" :class="{ on: sourceFilter === 'auto' }" @click="sourceFilter = 'auto'">自动</button>
          <button class="nb-btn sm" :class="{ on: sourceFilter === 'user' }" @click="sourceFilter = 'user'">玩家</button>
        </div>
      </div>

      <div v-if="loading" class="state"><span class="nb-spinner" /> 载入谱面…</div>
      <div v-else-if="error" class="state err">{{ error }}</div>
      <div v-else-if="!grouped.length" class="state">
        没有匹配的谱面。<RouterLink to="/editor">上传一首歌</RouterLink> 自动生成谱面后即可游玩。
      </div>

      <div v-else class="nb-scroll songs">
        <section
          v-for="(g, gi) in grouped"
          :key="g.title + g.artist"
          class="song nb-rise"
          :style="{ '--i': gi }"
        >
          <header>
            <CoverArt :seed="g.title + g.artist" :size="52" />
            <div class="meta">
              <b>{{ g.title }}</b>
              <small>{{ g.artist }} · {{ g.bpm.toFixed(0) }} BPM</small>
            </div>
          </header>
          <div class="diffs">
            <button
              v-for="c in g.list"
              :key="c.id"
              class="diff"
              :class="{ on: c.id === selectedId }"
              :style="{ '--lc': levelColor(c.level) }"
              @click="selectedId = c.id"
            >
              <span class="lv mono">{{ c.level }}</span>
              <span class="dn">{{ c.difficulty }}</span>
              <span class="km">{{ c.keyMode }}K</span>
              <span v-if="c.source !== 'builtin'" class="src">{{ c.source === 'auto' ? 'AUTO' : 'USER' }}</span>
            </button>
          </div>
        </section>
      </div>
    </aside>

    <!-- ------------------------------- detail ------------------------------- -->
    <section v-if="selected" class="detail">
      <div class="hero nb-panel nb-sheen">
        <div class="hero-top">
          <CoverArt :seed="selected.title + selected.artist" :size="132" :label="`${selected.keyMode}K`" />
          <div class="titles">
            <span class="nb-eyebrow">{{ selected.source === 'builtin' ? '内置谱面' : selected.source === 'auto' ? '自动生成' : '玩家谱面' }}</span>
            <h1>{{ selected.title }}</h1>
            <p class="artist">{{ selected.artist }}</p>
            <div class="badges">
              <span class="nb-chip lg" :style="{ borderColor: levelColor(selected.level), color: levelColor(selected.level) }">
                {{ selected.difficulty }} · Lv {{ selected.level }}
              </span>
              <span class="nb-chip lg">{{ selected.keyMode }}K</span>
              <span class="nb-chip">{{ fmtDuration(selected.duration) }}</span>
            </div>
          </div>
        </div>

        <div class="specs">
          <div class="nb-stat"><b class="mono">{{ selected.bpm.toFixed(1) }}</b><span>BPM</span></div>
          <div class="nb-stat"><b class="mono">{{ selected.noteCount }}</b><span>音符</span></div>
          <div class="nb-stat"><b class="mono">{{ selected.od }}</b><span>OD</span></div>
          <div class="nb-stat">
            <b class="mono">{{ (selected.noteCount / Math.max(1, selected.duration / 1000)).toFixed(1) }}</b>
            <span>平均 NPS</span>
          </div>
          <div class="nb-stat"><b class="mono">{{ selected.playCount }}</b><span>游玩</span></div>
        </div>

        <div v-if="windows" class="windows">
          <span class="nb-label" style="margin: 0">判定窗口 · OD {{ selected.od }}</span>
          <div class="wrow">
            <span><i style="background: #ffd76a" />PERFECT ±{{ windows.perfect.toFixed(1) }}</span>
            <span><i style="background: #5fd4ff" />GREAT ±{{ windows.great.toFixed(1) }}</span>
            <span><i style="background: #f2f6ff" />GOOD ±{{ windows.good.toFixed(1) }}</span>
            <span><i style="background: #c07ce8" />BAD ±{{ windows.bad.toFixed(1) }}</span>
          </div>
        </div>

        <ModSelector v-model="mods" />

        <div class="actions">
          <button class="nb-btn primary lg" :disabled="busy" @click="play()">开始游戏</button>
          <button class="nb-btn" :disabled="busy" @click="play({ autoplay: true })">观看 AUTO</button>
          <RouterLink :to="`/leaderboard/${selected.id}`" class="nb-btn ghost">完整排行榜</RouterLink>
          <RouterLink
            v-if="selected.ownerId && selected.ownerId === session.user?.id"
            :to="`/editor/${selected.id}`"
            class="nb-btn ghost"
          >
            编辑
          </RouterLink>
        </div>
        <p v-if="error" class="err-line">{{ error }}</p>
        <p v-if="!session.isLoggedIn" class="note">
          未登录也可游玩，成绩不会上传。<RouterLink to="/auth">登录</RouterLink> 后自动提交并进入排行榜。
        </p>
      </div>

      <div class="two">
        <div class="nb-panel block">
          <div class="block-head">
            <h3>排行榜</h3>
            <span class="nb-chip">{{ modKeyOf(mods) }}</span>
          </div>
          <table v-if="board.length">
            <tbody>
              <tr v-for="(row, i) in board" :key="row.id" :class="{ me: row.userId === session.user?.id }">
                <td class="pos mono">{{ i + 1 }}</td>
                <td class="who">{{ row.username }}</td>
                <td class="rk" :style="{ color: RANK_COLORS[row.rank as Rank] }">{{ row.rank }}</td>
                <td class="sc mono">{{ row.score.toLocaleString() }}</td>
                <td class="ac mono">{{ (row.accuracy * 100).toFixed(2) }}%</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="muted">该 Mod 组合下还没有成绩 —— 去抢个第一。</p>
        </div>

        <div class="nb-panel block">
          <div class="block-head"><h3>回放</h3></div>
          <div v-if="replays.length" class="replays">
            <button v-for="r in replays" :key="r.id" class="replay" :disabled="busy" @click="watchReplay(r.id)">
              <span class="rp-who">{{ r.username }}</span>
              <span class="rp-sc mono">{{ r.meta.score.toLocaleString() }}</span>
              <span class="rp-ac mono">{{ (r.meta.accuracy * 100).toFixed(2) }}%</span>
              <span class="rp-md">{{ r.meta.mods.length ? r.meta.mods.join('+') : 'NM' }}</span>
              <span class="rp-go">▶</span>
            </button>
          </div>
          <p v-else class="muted">还没有回放。完成一局后会自动上传。</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page {
  display: grid;
  grid-template-columns: minmax(320px, 400px) 1fr;
  gap: 16px;
  padding: 20px 24px 60px;
  max-width: 1500px;
  margin: 0 auto;
  align-items: start;
}

/* --------------------------------- list ---------------------------------- */

.list {
  padding: 16px;
  position: sticky;
  top: 82px;
  max-height: calc(100vh - 102px);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.filters {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.chips {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.spacer {
  flex-basis: 100%;
  height: 0;
}

.songs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-right: 6px;
}
.song header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}
.song .meta {
  min-width: 0;
}
.song .meta b {
  display: block;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.song .meta small {
  color: var(--text-3);
  font-size: 11px;
}
.diffs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.diff {
  display: grid;
  grid-template-columns: 26px 1fr auto auto;
  align-items: center;
  gap: 9px;
  padding: 7px 10px 7px 8px;
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  border-left: 3px solid var(--lc);
  background: rgba(255, 255, 255, 0.028);
  cursor: pointer;
  text-align: left;
  font-size: 12.5px;
  color: var(--text-2);
  transition: all var(--t-fast) var(--ease);
}
.diff:hover {
  background: rgba(140, 180, 255, 0.1);
  color: var(--text-1);
  transform: translateX(2px);
}
.diff.on {
  background: linear-gradient(90deg, rgba(69, 224, 255, 0.16), rgba(69, 224, 255, 0.04));
  border-color: rgba(69, 224, 255, 0.35);
  border-left-color: var(--lc);
  color: var(--text-1);
  box-shadow: inset 0 0 0 1px rgba(69, 224, 255, 0.14);
}
.lv {
  font-weight: 800;
  font-size: 13px;
  color: var(--lc);
  text-align: center;
}
.dn {
  font-weight: 620;
}
.km {
  font-size: 10.5px;
  color: var(--text-3);
  font-weight: 700;
}
.src {
  font-size: 9px;
  font-weight: 800;
  color: var(--magenta);
  letter-spacing: 0.1em;
}

.state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 24px 6px;
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.75;
}
.state.err {
  color: var(--red);
}

/* -------------------------------- detail --------------------------------- */

.detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.hero {
  padding: 26px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.hero-top {
  display: flex;
  gap: 22px;
  align-items: center;
  flex-wrap: wrap;
}
.titles {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.titles h1 {
  margin: 2px 0 0;
  font-size: clamp(24px, 3vw, 34px);
}
.artist {
  margin: 0 0 8px;
  color: var(--text-2);
  font-size: 13px;
}
.badges {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

.specs {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
  padding: 16px 0;
  border-top: 1px solid var(--stroke);
  border-bottom: 1px solid var(--stroke);
}

.windows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wrow {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-2);
}
.wrow span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.wrow i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}
.err-line {
  margin: 0;
  color: var(--red);
  font-size: 12.5px;
}

.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.block {
  padding: 20px;
}
.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.block h3 {
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-3);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
td {
  padding: 6px 4px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.045);
}
tr.me {
  background: rgba(69, 224, 255, 0.08);
}
.pos {
  color: var(--text-3);
  width: 26px;
}
.who {
  font-weight: 620;
}
.rk {
  font-weight: 900;
  text-align: center;
  width: 32px;
}
.sc,
.ac {
  text-align: right;
}
.ac {
  color: var(--text-3);
}
.muted {
  color: var(--text-3);
  font-size: 12.5px;
  margin: 0;
}

.replays {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.replay {
  display: grid;
  grid-template-columns: 1fr auto auto auto 16px;
  gap: 10px;
  align-items: center;
  padding: 8px 11px;
  border-radius: var(--r-sm);
  border: 1px solid var(--stroke);
  background: rgba(255, 255, 255, 0.028);
  cursor: pointer;
  font-size: 12px;
  text-align: left;
  color: var(--text-2);
  transition: all var(--t-fast) var(--ease);
}
.replay:hover:not(:disabled) {
  border-color: rgba(69, 224, 255, 0.45);
  background: rgba(69, 224, 255, 0.09);
  color: var(--text-1);
}
.rp-who {
  font-weight: 620;
}
.rp-ac,
.rp-md {
  color: var(--text-3);
  font-size: 11px;
}
.rp-go {
  color: var(--cyan);
}

@media (max-width: 1120px) {
  .page {
    grid-template-columns: 1fr;
  }
  .list {
    position: static;
    max-height: none;
  }
  .two {
    grid-template-columns: 1fr;
  }
}
</style>
