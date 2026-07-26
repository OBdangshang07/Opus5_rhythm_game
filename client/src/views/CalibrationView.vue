<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { audioEngine } from '@/stores/game';
import { useSession } from '@/stores/session';
import { clamp } from '@/core/types';

const session = useSession();
const audio = audioEngine();

type Mode = 'idle' | 'audio' | 'visual';
const mode = ref<Mode>('idle');
const periodMs = ref(500);
const taps = ref<number[]>([]);
const measuredAudio = ref<number | null>(null);
const measuredVisual = ref<number | null>(null);
const beatFlash = ref(0);
const visualEl = ref<HTMLDivElement | null>(null);

const audioOffset = ref(session.config.audioOffset);
const visualOffset = ref(session.config.visualOffset);

/** ctx times of clicks/pulses already scheduled, oldest first */
let scheduled: number[] = [];
let schedulerTimer: number | null = null;
let raf = 0;
let nextBeatCtx = 0;
let beatIndex = 0;

const stats = computed(() => {
  if (!taps.value.length) return null;
  const n = taps.value.length;
  const mean = taps.value.reduce((a, b) => a + b, 0) / n;
  const variance = taps.value.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return { n, mean: Math.round(mean * 10) / 10, sd: Math.round(Math.sqrt(variance) * 10) / 10 };
});

const suggestedVisual = computed(() => {
  if (measuredVisual.value === null) return null;
  const a = measuredAudio.value ?? audioOffset.value;
  return Math.round(measuredVisual.value - a);
});

/* ------------------------------- test driver ------------------------------ */

async function start(next: Mode) {
  await audio.unlock();
  stop();
  mode.value = next;
  taps.value = [];
  scheduled = [];
  beatIndex = 0;
  nextBeatCtx = audio.ctx.currentTime + 0.6;
  // Schedule ahead in a timer so the Web Audio clock — not setInterval — defines the beat.
  schedulerTimer = window.setInterval(schedule, 60);
  schedule();
  raf = requestAnimationFrame(visualLoop);
}

function schedule() {
  const horizon = audio.ctx.currentTime + 0.5;
  while (nextBeatCtx < horizon) {
    const accent = beatIndex % 4 === 0;
    if (mode.value === 'audio') audio.clickAt(nextBeatCtx, accent);
    scheduled.push(nextBeatCtx);
    if (scheduled.length > 64) scheduled.shift();
    nextBeatCtx += periodMs.value / 1000;
    beatIndex++;
  }
}

/** Drives the silent visual metronome and keeps the flash decaying smoothly. */
function visualLoop() {
  raf = requestAnimationFrame(visualLoop);
  const now = audio.ctx.currentTime;
  if (mode.value === 'visual') {
    // Distance to the nearest scheduled pulse, in beats.
    let nearest = Infinity;
    for (const t of scheduled) {
      const d = Math.abs(now - t);
      if (d < nearest) nearest = d;
    }
    beatFlash.value = clamp(1 - nearest / (periodMs.value / 1000 / 2), 0, 1) ** 3;
  } else if (mode.value === 'audio') {
    beatFlash.value *= 0.9;
  }
}

function stop() {
  if (schedulerTimer) window.clearInterval(schedulerTimer);
  schedulerTimer = null;
  cancelAnimationFrame(raf);
  raf = 0;
  mode.value = 'idle';
  beatFlash.value = 0;
}

function registerTap(perfTime: number) {
  if (mode.value === 'idle') return;
  // Convert the DOM timestamp into the AudioContext timeline.
  const tapCtx = audio.ctx.currentTime + (perfTime - performance.now()) / 1000;
  let best = Infinity;
  for (const t of scheduled) {
    const d = tapCtx - t;
    if (Math.abs(d) < Math.abs(best)) best = d;
  }
  if (!isFinite(best)) return;
  const ms = best * 1000;
  // Reject anything more than half a beat away: that was not an attempt at this beat.
  if (Math.abs(ms) > periodMs.value / 2) return;
  taps.value = [...taps.value, ms].slice(-40);
  beatFlash.value = 1;
}

function finish() {
  const s = stats.value;
  if (!s) return;
  if (mode.value === 'audio') measuredAudio.value = s.mean;
  else if (mode.value === 'visual') measuredVisual.value = s.mean;
  stop();
}

function applyAudio() {
  if (measuredAudio.value === null) return;
  audioOffset.value = clamp(Math.round(measuredAudio.value), -300, 300);
  save();
}
function applyVisual() {
  if (suggestedVisual.value === null) return;
  visualOffset.value = clamp(suggestedVisual.value, -300, 300);
  save();
}

function save() {
  session.patchConfig({ audioOffset: audioOffset.value, visualOffset: visualOffset.value });
}

function reset() {
  audioOffset.value = 0;
  visualOffset.value = 0;
  save();
}

function useReportedLatency() {
  audioOffset.value = clamp(audio.outputLatencyMs, -300, 300);
  save();
}

function onKey(e: KeyboardEvent) {
  if (e.key === ' ') {
    e.preventDefault();
    registerTap(e.timeStamp || performance.now());
  } else if (e.key === 'Escape') {
    stop();
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  stop();
});
</script>

<template>
  <div class="page">
    <header>
      <span class="nb-eyebrow">让画面、声音与判定对齐</span>
      <h1>延迟校准</h1>
      <p class="nb-sub">
        音频偏移补偿声音输出延迟（会同时移动判定与画面）；视觉偏移只移动音符显示，用来补偿显示器延迟。
        两者都可在 ±300ms 内独立调整，保存后随账号同步。
      </p>
    </header>

    <section class="sliders nb-panel">
      <div class="slider-row">
        <div class="head">
          <span class="nb-label" style="margin: 0">音频偏移 (Audio Offset)</span>
          <b class="mono val">{{ audioOffset > 0 ? '+' : '' }}{{ audioOffset }} ms</b>
        </div>
        <input
          v-model.number="audioOffset"
          class="nb-range"
          type="range"
          min="-300"
          max="300"
          step="1"
          @change="save()"
        />
        <div class="ticks mono"><span>-300</span><span>0</span><span>+300</span></div>
        <p class="explain">数值增大 = 系统认为你按得偏晚，判定整体提前。若总是被判 <b>偏晚</b>，请调大。</p>
      </div>

      <div class="slider-row">
        <div class="head">
          <span class="nb-label" style="margin: 0">视觉偏移 (Visual Offset)</span>
          <b class="mono val">{{ visualOffset > 0 ? '+' : '' }}{{ visualOffset }} ms</b>
        </div>
        <input
          v-model.number="visualOffset"
          class="nb-range"
          type="range"
          min="-300"
          max="300"
          step="1"
          @change="save()"
        />
        <div class="ticks mono"><span>-300</span><span>0</span><span>+300</span></div>
        <p class="explain">数值增大 = 音符更早抵达判定线（画面提前），仅影响显示，不影响判定时间轴。</p>
      </div>

      <div class="slider-actions">
        <button class="nb-btn sm ghost" @click="useReportedLatency()">
          使用浏览器报告的输出延迟 ({{ audio.outputLatencyMs }}ms)
        </button>
        <button class="nb-btn sm ghost" @click="reset()">全部归零</button>
      </div>
    </section>

    <section class="tests">
      <div class="nb-panel test">
        <h3>① 听声校准 → 音频偏移</h3>
        <p class="tip">播放节拍器，跟着<b>听到的</b>声音按空格。至少敲 16 次后点“采用”。</p>
        <div class="row">
          <button class="nb-btn sm" :class="{ on: mode === 'audio' }" @click="mode === 'audio' ? stop() : start('audio')">
            {{ mode === 'audio' ? '停止' : '开始听声测试' }}
          </button>
          <select v-model.number="periodMs" class="nb-select sm" style="width: 130px">
            <option :value="400">150 BPM</option>
            <option :value="500">120 BPM</option>
            <option :value="600">100 BPM</option>
            <option :value="750">80 BPM</option>
          </select>
          <button class="nb-btn sm ghost" :disabled="!stats || mode !== 'audio'" @click="finish()">记录结果</button>
        </div>
        <p v-if="measuredAudio !== null" class="result">
          实测平均延迟 <b class="mono">{{ measuredAudio > 0 ? '+' : '' }}{{ measuredAudio }} ms</b>
          <button class="nb-btn sm primary" @click="applyAudio()">采用为音频偏移</button>
        </p>
      </div>

      <div class="nb-panel test">
        <h3>② 看图校准 → 视觉偏移</h3>
        <p class="tip">静音节拍器：光带每次<b>撞到中线</b>时按空格。系统会扣除听声延迟后给出建议值。</p>
        <div class="row">
          <button
            class="nb-btn sm"
            :class="{ on: mode === 'visual' }"
            @click="mode === 'visual' ? stop() : start('visual')"
          >
            {{ mode === 'visual' ? '停止' : '开始看图测试' }}
          </button>
          <button class="nb-btn sm ghost" :disabled="!stats || mode !== 'visual'" @click="finish()">记录结果</button>
        </div>
        <p v-if="measuredVisual !== null" class="result">
          实测视觉延迟 <b class="mono">{{ measuredVisual > 0 ? '+' : '' }}{{ measuredVisual }} ms</b>
          → 建议视觉偏移 <b class="mono">{{ suggestedVisual }} ms</b>
          <button class="nb-btn sm primary" @click="applyVisual()">采用</button>
        </p>
      </div>
    </section>

    <section v-if="mode !== 'idle'" class="arena nb-panel">
      <div ref="visualEl" class="pulse-track">
        <div class="line" />
        <div
          class="orb"
          :style="{
            transform: `translate(-50%,-50%) scale(${1 + beatFlash * 1.9})`,
            opacity: 0.25 + beatFlash * 0.75,
          }"
        />
      </div>
      <p class="press">按 <kbd>空格</kbd> 打点 · <kbd>Esc</kbd> 停止</p>

      <div v-if="stats" class="tapstats">
        <div><span class="nb-label">次数</span><b class="mono">{{ stats.n }}</b></div>
        <div><span class="nb-label">平均</span><b class="mono">{{ stats.mean > 0 ? '+' : '' }}{{ stats.mean }} ms</b></div>
        <div><span class="nb-label">标准差</span><b class="mono">{{ stats.sd }} ms</b></div>
      </div>

      <div class="scatter">
        <i class="zero" />
        <span
          v-for="(t, i) in taps"
          :key="i"
          class="dot"
          :style="{
            left: `${50 + clamp(t / (periodMs / 2), -1, 1) * 50}%`,
            opacity: 0.35 + (i / Math.max(1, taps.length - 1)) * 0.65,
          }"
        />
      </div>
      <div class="scatter-axis mono">
        <span>-{{ Math.round(periodMs / 2) }}ms（早）</span><span>0</span><span>+{{ Math.round(periodMs / 2) }}ms（晚）</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.page {
  max-width: 980px;
  margin: 0 auto;
  padding: 26px 22px 60px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
header h1 {
  margin: 5px 0 10px;
  font-size: 28px;
}
header p {
  margin: 0;
  max-width: 780px;
}

.sliders {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}
.slider-row .head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
}
.val {
  font-size: 19px;
  color: var(--cyan);
}
.ticks {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-3);
}
.explain {
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.7;
}
.slider-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.tests {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.test {
  padding: 18px;
}
.test h3 {
  margin: 0 0 8px;
  font-size: 14px;
}
.tip {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.7;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.nb-btn.on {
  border-color: var(--cyan);
  color: var(--cyan);
  background: rgba(69, 224, 255, 0.14);
}
.result {
  margin: 14px 0 0;
  font-size: 12.5px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.result b {
  color: var(--gold);
  font-size: 15px;
}

.arena {
  padding: 22px;
}
.pulse-track {
  position: relative;
  height: 130px;
  border-radius: 10px;
  background: radial-gradient(circle at 50% 50%, rgba(69, 224, 255, 0.1), transparent 65%);
  overflow: hidden;
}
.line {
  position: absolute;
  left: 50%;
  top: 8%;
  bottom: 8%;
  width: 2px;
  background: linear-gradient(180deg, transparent, #fff, transparent);
  transform: translateX(-50%);
}
.orb {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: radial-gradient(circle, #fff 0%, var(--cyan) 45%, transparent 72%);
  will-change: transform, opacity;
}
.press {
  text-align: center;
  color: var(--text-3);
  font-size: 12px;
  margin: 12px 0 0;
}
kbd {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--stroke);
  background: rgba(20, 26, 52, 0.85);
  font-family: var(--mono);
  font-size: 11px;
}

.tapstats {
  display: flex;
  gap: 26px;
  justify-content: center;
  margin-top: 16px;
}
.tapstats div {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.tapstats b {
  font-size: 17px;
}

.scatter {
  position: relative;
  height: 44px;
  margin-top: 14px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--stroke);
}
.scatter .zero {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(255, 255, 255, 0.35);
}
.dot {
  position: absolute;
  top: 50%;
  width: 6px;
  height: 6px;
  margin: -3px 0 0 -3px;
  border-radius: 50%;
  background: var(--gold);
  box-shadow: 0 0 8px rgba(255, 215, 106, 0.8);
}
.scatter-axis {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-3);
  margin-top: 5px;
}

@media (max-width: 820px) {
  .tests {
    grid-template-columns: 1fr;
  }
}
</style>
