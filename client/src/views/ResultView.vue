<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import CelebrationCanvas from '@/components/CelebrationCanvas.vue';
import RankAssembly from '@/components/RankAssembly.vue';
import { RANK_COLORS, type Rank } from '@/core/game/Scoring';
import { JUDGEMENT_COLORS, JUDGEMENT_LABELS } from '@/core/game/Judge';
import { describeMods, type ModId } from '@/core/game/Mods';
import { clamp, JUDGEMENTS } from '@/core/types';
import { useGameStore } from '@/stores/game';
import { useSession } from '@/stores/session';

const router = useRouter();
const game = useGameStore();
const session = useSession();

const result = computed(() => game.result);
const rank = computed<Rank>(() => (result.value?.rank ?? 'D') as Rank);
const rankColor = computed(() => RANK_COLORS[rank.value]);

/* -------------------- rolling score counter -------------------- */
const shownScore = ref(0);
let raf = 0;

onMounted(() => {
  if (!result.value) {
    void router.replace('/songs');
    return;
  }
  const target = result.value.score;
  const start = performance.now();
  const dur = 1700;
  const tick = () => {
    const p = clamp((performance.now() - start) / dur, 0, 1);
    // easeOutExpo: fast climb, long settle — reads as a slot machine landing.
    const e = p === 1 ? 1 : 1 - Math.pow(2, -11 * p);
    shownScore.value = Math.round(target * e);
    if (p < 1) raf = requestAnimationFrame(tick);
    else shownScore.value = target;
  };
  raf = requestAnimationFrame(tick);
});

onBeforeUnmount(() => cancelAnimationFrame(raf));

/* ----------------------- error histogram ----------------------- */
const histogram = computed(() => {
  const r = result.value;
  if (!r) return [];
  const buckets = 41; // ±100 ms in 5 ms bins
  const bins = new Array(buckets).fill(0);
  for (const s of r.samples) {
    const idx = Math.round((clamp(s.error, -100, 100) + 100) / 5);
    bins[clamp(idx, 0, buckets - 1)]++;
  }
  const max = Math.max(1, ...bins);
  return bins.map((v, i) => ({
    h: v / max,
    ms: (i - 20) * 5,
    count: v,
  }));
});

const counts = computed(() => result.value?.counts ?? { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 });
const fullCombo = computed(() => counts.value.miss === 0 && (result.value?.maxCombo ?? 0) > 0);
const allPerfect = computed(
  () => counts.value.great === 0 && counts.value.good === 0 && counts.value.bad === 0 && counts.value.miss === 0,
);

function retry() {
  if (!game.chart) return void router.push('/songs');
  game.replay = null;
  game.autoplay = false;
  void router.push('/play');
}

function watchOwnReplay() {
  const r = result.value;
  if (!r || !r.replay.length || !game.chart) return;
  game.replay = {
    events: r.replay,
    meta: {
      username: session.user?.username ?? '你',
      score: r.score,
      accuracy: r.accuracy,
      mods: r.mods,
      maxCombo: r.maxCombo,
    },
  };
  game.mods = r.mods as ModId[];
  game.autoplay = false;
  void router.push('/play');
}
</script>

<template>
  <div v-if="result" class="result">
    <CelebrationCanvas :rank="rank" :density="session.config.gfx.particles" />

    <div class="inner">
      <header class="head">
        <div>
          <span class="nb-eyebrow">结算</span>
          <h1>{{ result.chartTitle }}</h1>
          <p class="meta">
            {{ result.chartDifficulty }} · {{ result.keyMode }}K · OD {{ result.od }} ·
            {{ describeMods(result.mods as ModId[]) }}
            <span v-if="result.rate !== 1" class="mono"> · {{ result.rate.toFixed(2) }}×</span>
          </p>
        </div>
        <div class="flags">
          <span v-if="allPerfect" class="flag ap">ALL PERFECT</span>
          <span v-else-if="fullCombo" class="flag fc">FULL COMBO</span>
        </div>
      </header>

      <section class="core">
        <div class="rank-wrap">
          <RankAssembly :rank="rank" :color="rankColor" :size="240" />
        </div>

        <div class="numbers">
          <div class="score mono" :style="{ color: rankColor }">
            {{ shownScore.toLocaleString() }}
          </div>
          <div class="big-row">
            <div>
              <span class="nb-label">准确率</span>
              <b class="mono">{{ (result.accuracy * 100).toFixed(2) }}%</b>
            </div>
            <div>
              <span class="nb-label">最大连击</span>
              <b class="mono">{{ result.maxCombo }}</b>
            </div>
            <div>
              <span class="nb-label">判定数</span>
              <b class="mono">{{ result.totalJudgements }}</b>
            </div>
          </div>
        </div>
      </section>

      <section class="grid">
        <div class="nb-panel block">
          <h3>判定分布</h3>
          <div class="judges">
            <div v-for="j in JUDGEMENTS" :key="j" class="jrow">
              <span class="jlabel" :style="{ color: JUDGEMENT_COLORS[j] }">{{ JUDGEMENT_LABELS[j] }}</span>
              <div class="jbar">
                <i
                  :style="{
                    width: `${(counts[j] / Math.max(1, result.totalJudgements)) * 100}%`,
                    background: JUDGEMENT_COLORS[j],
                  }"
                />
              </div>
              <b class="mono">{{ counts[j] }}</b>
            </div>
          </div>
        </div>

        <div class="nb-panel block">
          <h3>打击偏差</h3>
          <div class="hist">
            <div
              v-for="(b, i) in histogram"
              :key="i"
              class="hbar"
              :title="`${b.ms > 0 ? '+' : ''}${b.ms}ms · ${b.count}`"
              :style="{
                height: `${Math.max(2, b.h * 100)}%`,
                background:
                  Math.abs(b.ms) <= 16
                    ? JUDGEMENT_COLORS.perfect
                    : Math.abs(b.ms) <= 33
                      ? JUDGEMENT_COLORS.great
                      : Math.abs(b.ms) <= 66
                        ? JUDGEMENT_COLORS.good
                        : JUDGEMENT_COLORS.bad,
              }"
            />
            <i class="center" />
          </div>
          <div class="hist-axis mono"><span>-100ms</span><span>0</span><span>+100ms</span></div>
          <div class="timing">
            <div><span class="nb-label">平均偏差</span><b class="mono">{{ result.timing.mean > 0 ? '+' : '' }}{{ result.timing.mean }}ms</b></div>
            <div><span class="nb-label">标准差</span><b class="mono">{{ result.timing.stdDev }}ms</b></div>
            <div><span class="nb-label">不稳定度</span><b class="mono">{{ result.timing.unstableRate }}</b></div>
          </div>
          <p v-if="Math.abs(result.timing.mean) > 12" class="tip">
            平均偏差 {{ result.timing.mean > 0 ? '偏晚' : '偏早' }} {{ Math.abs(result.timing.mean) }}ms —
            建议把音频偏移调整为
            <b class="mono">{{ Math.round(result.audioOffset + result.timing.mean) }}ms</b>
            (<RouterLink to="/calibrate">前往校准</RouterLink>)
          </p>
        </div>
      </section>

      <footer class="actions">
        <button class="nb-btn primary" @click="retry()">再来一次</button>
        <button v-if="result.replay.length" class="nb-btn" @click="watchOwnReplay()">观看本局回放</button>
        <RouterLink :to="`/leaderboard/${result.chartId}`" class="nb-btn">排行榜</RouterLink>
        <RouterLink to="/songs" class="nb-btn ghost">返回选曲</RouterLink>
      </footer>
    </div>
  </div>

  <div v-else class="empty">
    <p>没有可显示的结算数据。</p>
    <RouterLink to="/songs" class="nb-btn">返回选曲</RouterLink>
  </div>
</template>

<style scoped>
.result {
  position: relative;
  min-height: 100%;
  overflow: hidden;
}
.inner {
  position: relative;
  z-index: 2;
  max-width: 1080px;
  margin: 0 auto;
  padding: 30px 22px 60px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
h1 {
  margin: 5px 0 0;
  font-size: 30px;
}
.meta {
  margin: 6px 0 0;
  color: var(--text-2);
  font-size: 13px;
}
.flag {
  padding: 6px 14px;
  border-radius: 999px;
  font-weight: 900;
  font-size: 12px;
  letter-spacing: 0.14em;
}
.flag.fc {
  color: #04121c;
  background: linear-gradient(135deg, var(--cyan), #7de3ff);
}
.flag.ap {
  color: #1d1400;
  background: linear-gradient(135deg, var(--gold), #fff0b8);
  box-shadow: 0 0 26px rgba(255, 215, 106, 0.55);
}

.core {
  display: flex;
  align-items: center;
  gap: 40px;
  margin: 26px 0 24px;
  flex-wrap: wrap;
}
.rank-wrap {
  filter: drop-shadow(0 0 40px rgba(255, 255, 255, 0.14));
}
.numbers {
  flex: 1;
  min-width: 280px;
}
.score {
  font-size: clamp(46px, 8vw, 82px);
  font-weight: 900;
  line-height: 1;
  letter-spacing: -0.02em;
  text-shadow: 0 0 44px currentColor;
}
.big-row {
  display: flex;
  gap: 34px;
  margin-top: 18px;
  flex-wrap: wrap;
}
.big-row b {
  font-size: 24px;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: 14px;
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

.judges {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.jrow {
  display: grid;
  grid-template-columns: 70px 1fr 46px;
  align-items: center;
  gap: 10px;
  font-size: 11.5px;
}
.jlabel {
  font-weight: 800;
  letter-spacing: 0.05em;
}
.jbar {
  height: 7px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}
.jbar i {
  display: block;
  height: 100%;
  border-radius: 4px;
  transition: width 0.6s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.jrow b {
  text-align: right;
  font-size: 13px;
}

.hist {
  position: relative;
  display: flex;
  align-items: flex-end;
  gap: 1px;
  height: 96px;
  padding: 0 2px;
  border-bottom: 1px solid var(--stroke);
}
.hbar {
  flex: 1;
  border-radius: 2px 2px 0 0;
  opacity: 0.85;
  min-height: 2px;
}
.hist .center {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(255, 255, 255, 0.3);
}
.hist-axis {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-3);
  margin-top: 5px;
}
.timing {
  display: flex;
  gap: 26px;
  margin-top: 14px;
  flex-wrap: wrap;
}
.timing b {
  font-size: 16px;
}
.tip {
  margin: 12px 0 0;
  font-size: 11.5px;
  color: var(--gold);
  line-height: 1.7;
}

.actions {
  display: flex;
  gap: 10px;
  margin-top: 22px;
  flex-wrap: wrap;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 90px 20px;
  color: var(--text-2);
}

@media (max-width: 900px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
