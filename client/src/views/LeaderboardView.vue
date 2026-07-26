<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, type ChartSummary, type ScoreRow } from '@/api/client';
import { RANK_COLORS, type Rank } from '@/core/game/Scoring';
import { useSession } from '@/stores/session';

const route = useRoute();
const session = useSession();

interface GlobalRow {
  userId: string;
  username: string;
  total: number;
  plays: number;
  bestAcc: number;
}

const scope = ref<'global' | 'chart'>('global');
const chartId = ref<string | null>((route.params.chartId as string) ?? null);
const charts = ref<ChartSummary[]>([]);
const modKey = ref<string>('');
const availableModKeys = ref<string[]>([]);
const chartRows = ref<ScoreRow[]>([]);
const globalRows = ref<GlobalRow[]>([]);
const mine = ref<ScoreRow[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);

const selectedChart = computed(() => charts.value.find((c) => c.id === chartId.value) ?? null);

async function loadCharts() {
  try {
    charts.value = (await api.charts()).charts;
  } catch {
    charts.value = [];
  }
}

async function load() {
  loading.value = true;
  error.value = null;
  try {
    if (scope.value === 'global' || !chartId.value) {
      const res = await api.leaderboard({ limit: 100 });
      globalRows.value = res.rows as GlobalRow[];
    } else {
      const res = await api.leaderboard({
        chartId: chartId.value,
        modKey: modKey.value || undefined,
        limit: 100,
      });
      chartRows.value = res.rows as ScoreRow[];
      availableModKeys.value = res.availableModKeys ?? [];
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    loading.value = false;
  }
}

async function loadMine() {
  if (!session.isLoggedIn) return;
  try {
    mine.value = (await api.myScores()).scores.slice(0, 15);
  } catch {
    mine.value = [];
  }
}

onMounted(async () => {
  if (chartId.value) scope.value = 'chart';
  await Promise.all([loadCharts(), load(), loadMine()]);
});

watch([scope, chartId, modKey], load);

const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <div class="page">
    <header class="nb-head">
      <div>
        <span class="nb-eyebrow">全球竞争</span>
        <h1>排行榜</h1>
        <p class="nb-sub">成绩按「谱面 × Mod 组合」分桶，每人每桶只取最佳。</p>
      </div>
      <div class="tabs">
        <button class="nb-btn sm" :class="{ on: scope === 'global' }" @click="scope = 'global'">全球总榜</button>
        <button class="nb-btn sm" :class="{ on: scope === 'chart' }" @click="scope = 'chart'">单谱面</button>
      </div>
    </header>

    <section v-if="scope === 'chart'" class="picker nb-panel">
      <label class="f">
        <span class="nb-label">谱面（歌曲 + 难度）</span>
        <select v-model="chartId" class="nb-select">
          <option :value="null" disabled>选择谱面…</option>
          <option v-for="c in charts" :key="c.id" :value="c.id">
            {{ c.title }} — {{ c.difficulty }} · {{ c.keyMode }}K · Lv {{ c.level }}
          </option>
        </select>
      </label>
      <label class="f s">
        <span class="nb-label">Mod 组合</span>
        <select v-model="modKey" class="nb-select">
          <option value="">全部 Mod</option>
          <option v-for="k in availableModKeys" :key="k" :value="k">{{ k }}</option>
        </select>
      </label>
      <RouterLink v-if="selectedChart" to="/songs" class="nb-btn sm">去游玩</RouterLink>
    </section>

    <section class="nb-panel table-wrap">
      <div v-if="loading" class="state"><span class="nb-spinner" /> 载入中…</div>
      <div v-else-if="error" class="state err">{{ error }}</div>

      <template v-else-if="scope === 'global'">
        <div v-if="!globalRows.length" class="state">还没有任何成绩。</div>
        <table v-else>
          <thead>
            <tr><th>#</th><th>玩家</th><th class="r">总分（各谱面最佳之和）</th><th class="r">上榜数</th><th class="r">最佳准确率</th></tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, i) in globalRows"
              :key="row.userId"
              :class="{ me: row.userId === session.user?.id, top: i < 3 }"
            >
              <td class="pos mono">{{ i + 1 }}</td>
              <td class="who">{{ row.username }}</td>
              <td class="r mono">{{ row.total.toLocaleString() }}</td>
              <td class="r mono">{{ row.plays }}</td>
              <td class="r mono">{{ (row.bestAcc * 100).toFixed(2) }}%</td>
            </tr>
          </tbody>
        </table>
      </template>

      <template v-else>
        <div v-if="!chartId" class="state">先选择一个谱面。</div>
        <div v-else-if="!chartRows.length" class="state">该条件下还没有成绩。</div>
        <table v-else>
          <thead>
            <tr>
              <th>#</th><th>玩家</th><th>评级</th><th class="r">分数</th><th class="r">准确率</th>
              <th class="r">连击</th><th>Mod</th><th class="r">时间</th><th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in chartRows" :key="row.id" :class="{ me: row.userId === session.user?.id }">
              <td class="pos mono">{{ row.position }}</td>
              <td class="who">{{ row.username }}</td>
              <td class="rk" :style="{ color: RANK_COLORS[row.rank as Rank] }">{{ row.rank }}</td>
              <td class="r mono">{{ row.score.toLocaleString() }}</td>
              <td class="r mono">{{ (row.accuracy * 100).toFixed(2) }}%</td>
              <td class="r mono">{{ row.maxCombo }}</td>
              <td class="md">{{ row.modKey }}</td>
              <td class="r mono dim">{{ fmtDate(row.createdAt) }}</td>
              <td class="r">
                <RouterLink v-if="row.replayId" to="/songs" class="rp">有回放</RouterLink>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </section>

    <section v-if="mine.length" class="nb-panel table-wrap">
      <h3>我的最近成绩</h3>
      <table>
        <thead>
          <tr><th>谱面</th><th>评级</th><th class="r">分数</th><th class="r">准确率</th><th>Mod</th><th class="r">时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in mine" :key="row.id">
            <td class="who">{{ row.chartTitle }} <small class="dim">{{ row.chartDifficulty }}</small></td>
            <td class="rk" :style="{ color: RANK_COLORS[row.rank as Rank] }">{{ row.rank }}</td>
            <td class="r mono">{{ row.score.toLocaleString() }}</td>
            <td class="r mono">{{ (row.accuracy * 100).toFixed(2) }}%</td>
            <td class="md">{{ row.modKey }}</td>
            <td class="r mono dim">{{ fmtDate(row.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
    </section>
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
h1 {
  margin: 4px 0 0;
  font-size: 28px;
}
.nb-sub {
  margin: 6px 0 0;
  max-width: 520px;
}
.tabs {
  display: flex;
  gap: 7px;
}
.nb-btn.on {
  border-color: var(--cyan);
  color: var(--cyan);
  background: rgba(69, 224, 255, 0.14);
}

.picker {
  display: flex;
  gap: 14px;
  padding: 14px;
  align-items: flex-end;
  flex-wrap: wrap;
}
.f {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 220px;
}
.f.s {
  flex: 0 0 180px;
  min-width: 160px;
}

.table-wrap {
  padding: 16px;
  overflow-x: auto;
}
.table-wrap h3 {
  margin: 0 0 12px;
  font-size: 12px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  min-width: 620px;
}
th {
  text-align: left;
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-3);
  padding: 0 6px 8px;
  font-weight: 700;
}
td {
  padding: 7px 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.055);
}
.r {
  text-align: right;
}
.pos {
  color: var(--text-3);
  width: 40px;
}
.who {
  font-weight: 600;
}
.rk {
  font-weight: 900;
  width: 46px;
}
.md {
  color: var(--text-2);
  font-size: 11.5px;
}
.dim {
  color: var(--text-3);
  font-size: 11.5px;
}
tr.me {
  background: rgba(69, 224, 255, 0.09);
}
tr.top .pos {
  color: var(--gold);
  font-weight: 800;
}
.rp {
  font-size: 11px;
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 26px 6px;
  color: var(--text-2);
  font-size: 13px;
}
.state.err {
  color: var(--red);
}
</style>
