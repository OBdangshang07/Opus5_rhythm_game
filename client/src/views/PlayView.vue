<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api/client';
import { audioEngine, useGameStore } from '@/stores/game';
import { useSession } from '@/stores/session';
import { useRealtime } from '@/stores/realtime';
import { GameEngine, type PlayResult } from '@/core/game/GameEngine';
import { InputManager, describeKey } from '@/core/game/InputManager';
import { Renderer } from '@/core/render/Renderer';
import { isBuiltin } from '@/core/audio/synth';
import { clamp } from '@/core/types';

const router = useRouter();
const game = useGameStore();
const session = useSession();
const realtime = useRealtime();
const audio = audioEngine();

const stage = ref<'loading' | 'ready' | 'playing' | 'paused' | 'done' | 'error'>('loading');
const loadProgress = ref(0);
const loadLabel = ref('准备音频');
/** true while the offline synth is running — its duration is not knowable in advance */
const indeterminate = ref(false);
const errorMsg = ref<string | null>(null);
const countdown = ref<number | null>(null);
const submitState = ref<'idle' | 'sending' | 'ok' | 'fail'>('idle');
const submitNote = ref<string | null>(null);

const stageEl = ref<HTMLDivElement | null>(null);
const engineRef = shallowRef<GameEngine | null>(null);
let renderer: Renderer | null = null;
let input: InputManager | null = null;
let rafId = 0;
let resizeObs: ResizeObserver | null = null;
let progressTimer: number | null = null;
let finishing = false;

const chart = computed(() => game.chart);
const isReplay = computed(() => !!game.replay);
const isBattle = computed(() => !!game.battleRoom);
const keybinds = computed(() => session.config.keybinds[String(chart.value?.keyMode ?? 4)] ?? ['d', 'f', 'j', 'k']);

/* -------------------------------- lifecycle -------------------------------- */

onMounted(async () => {
  if (!chart.value) {
    await router.replace('/songs');
    return;
  }
  try {
    await audio.unlock();
    await prepareAudio();
    buildEngine();
    startLoop();
  } catch (err) {
    errorMsg.value = (err as Error).message;
    stage.value = 'error';
  }
});

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId);
  if (progressTimer) window.clearInterval(progressTimer);
  input?.detach();
  resizeObs?.disconnect();
  engineRef.value?.abort();
  renderer?.dispose();
  audio.stop();
  audio.setRate(1);
});

async function prepareAudio() {
  const c = chart.value!;
  loadLabel.value = isBuiltin(c.audioUrl) ? '准备内置音轨' : '下载并解码音频';
  if (game.localBuffer && game.localBufferUrl === c.audioUrl) {
    audio.setBuffer(game.localBuffer);
    loadProgress.value = 1;
  } else {
    await audio.loadUrl(
      c.audioUrl,
      (f) => (loadProgress.value = f),
      (stage) => {
        indeterminate.value = stage === 'rendering';
        loadLabel.value =
          stage === 'rendering'
            ? '首次合成内置音轨（离线渲染约十几秒，完成后会缓存到本地，下次秒开）'
            : '读取已缓存的内置音轨';
      },
    );
    indeterminate.value = false;
  }
  if (!c.duration) c.duration = audio.durationMs;
  audio.setVolumes(session.config.volume);
}

function buildEngine() {
  const c = chart.value!;
  const engine = new GameEngine({
    chart: c,
    mods: game.mods,
    config: session.config,
    audio,
    autoplay: game.autoplay,
    replay: game.replay?.events ?? null,
    leadInMs: isBattle.value ? 0 : 1900,
  });
  engineRef.value = engine;

  renderer = new Renderer(stageEl.value!, c.keyMode, {
    bloom: session.config.gfx.bloom,
    chromatic: session.config.gfx.chromatic,
    particles: session.config.gfx.particles,
    shake: session.config.gfx.shake,
    perspective: session.config.gfx.perspective,
  });

  resizeObs = new ResizeObserver(() => renderer?.resize(c.keyMode));
  resizeObs.observe(stageEl.value!);

  if (!isReplay.value && !game.autoplay) {
    input = new InputManager(c.keyMode, keybinds.value);
    input.onLane = (e) => {
      if (e.down) engine.inputDown(e.lane, e.perfTime);
      else engine.inputUp(e.lane, e.perfTime);
    };
    input.onPause = togglePause;
    input.onRestart = restart;
    input.onSkip = skipIntro;
    input.attach(renderer.output, (x) => renderer!.laneAtClientX(x));
  } else {
    // Replay/auto: only the meta keys are live.
    input = new InputManager(c.keyMode, []);
    input.onPause = togglePause;
    input.onRestart = restart;
    input.attach();
  }

  stage.value = 'ready';
  begin();
}

function begin() {
  const engine = engineRef.value!;
  if (isBattle.value && game.battleStartAt) {
    // Convert the room's absolute server timestamp into this machine's AudioContext clock.
    const localTarget = realtime.serverToLocal(game.battleStartAt);
    const deltaSec = (localTarget - Date.now()) / 1000;
    engine.start(audio.ctx.currentTime + Math.max(0.1, deltaSec));
  } else {
    engine.start();
  }
  stage.value = 'playing';

  if (isBattle.value) {
    progressTimer = window.setInterval(() => {
      const s = engine.scoring;
      realtime.reportProgress({
        score: s.score,
        combo: s.combo,
        accuracy: s.projectedAccuracy,
        maxCombo: s.maxCombo,
        progress: s.progress,
      });
    }, 250);
  }
}

function startLoop() {
  const loop = () => {
    rafId = requestAnimationFrame(loop);
    const engine = engineRef.value;
    if (!engine || !renderer) return;

    engine.update();
    countdown.value = engine.songTime < -80 ? Math.ceil(-engine.songTime / 1000) : null;
    renderer.frame(engine, audio.isPlaying ? audio.spectrum() : null);

    if (engine.state === 'finished' && !finishing) {
      finishing = true;
      void complete(engine.result());
    }
  };
  rafId = requestAnimationFrame(loop);
}

/* --------------------------------- controls -------------------------------- */

function togglePause() {
  const engine = engineRef.value;
  if (!engine || isBattle.value) return; // no pausing in a live match
  if (engine.state === 'running') {
    engine.pause();
    stage.value = 'paused';
  } else if (engine.state === 'paused') {
    engine.resume();
    stage.value = 'playing';
  }
}

function skipIntro() {
  const engine = engineRef.value;
  const c = chart.value;
  if (!engine || !c || !c.notes.length || engine.state !== 'running') return;
  const first = c.notes[0].t;
  if (first - engine.songTime > 4000) engine.seek(first - 2500);
}

function restart() {
  if (isBattle.value) return;
  cancelAnimationFrame(rafId);
  input?.detach();
  resizeObs?.disconnect();
  engineRef.value?.abort();
  renderer?.dispose();
  renderer = null;
  finishing = false;
  submitState.value = 'idle';
  submitNote.value = null;
  buildEngine();
  startLoop();
}

async function quit() {
  engineRef.value?.abort();
  await router.push('/songs');
}

/* -------------------------------- completion ------------------------------- */

async function complete(result: PlayResult) {
  stage.value = 'done';
  game.result = result;
  if (progressTimer) window.clearInterval(progressTimer);

  if (isBattle.value) {
    realtime.reportFinish({
      score: result.score,
      accuracy: result.accuracy,
      maxCombo: result.maxCombo,
      rank: result.rank,
    });
  }

  const canSubmit =
    session.isLoggedIn && !game.autoplay && !isReplay.value && result.totalJudgements > 0 && chart.value?.id;
  if (canSubmit) {
    submitState.value = 'sending';
    try {
      const res = await api.submitScore({
        chartId: chart.value!.id,
        score: result.score,
        accuracy: result.accuracy,
        maxCombo: result.maxCombo,
        counts: result.counts,
        mods: result.mods,
        replay: result.replay.length
          ? { events: result.replay, audioOffset: result.audioOffset, visualOffset: result.visualOffset }
          : undefined,
      });
      submitState.value = 'ok';
      submitNote.value = `已上传 · 榜上第 ${res.placement} / ${res.boardSize}`;
    } catch (err) {
      submitState.value = 'fail';
      submitNote.value = (err as Error).message;
    }
  } else if (game.autoplay) {
    submitNote.value = 'AUTO 演示不计入成绩';
  } else if (isReplay.value) {
    submitNote.value = '回放模式';
  } else if (!session.isLoggedIn) {
    submitNote.value = '未登录 · 成绩未上传';
  }

  // Give the last particles a beat to finish before switching screens.
  window.setTimeout(() => void router.push('/result'), 900);
}

/* --------------------------------- battle HUD ------------------------------ */

const myLive = computed(() => {
  const s = engineRef.value?.scoring;
  return s ? { score: s.score, combo: s.combo, accuracy: s.projectedAccuracy } : null;
});
const diff = computed(() => {
  if (!myLive.value || !realtime.opponentLive) return 0;
  return myLive.value.score - realtime.opponentLive.score;
});
const battleBar = computed(() => {
  const mine = myLive.value?.score ?? 0;
  const theirs = realtime.opponentLive?.score ?? 0;
  const total = mine + theirs;
  return total > 0 ? clamp(mine / total, 0.05, 0.95) : 0.5;
});
</script>

<template>
  <div class="play">
    <div ref="stageEl" class="stage" />

    <!-- loading -->
    <div v-if="stage === 'loading'" class="veil">
      <div class="load">
        <h2>{{ chart?.title }}</h2>
        <p>{{ loadLabel }}</p>
        <div class="bar" :class="{ indeterminate }">
          <i :style="indeterminate ? undefined : { width: `${Math.round(loadProgress * 100)}%` }" />
        </div>
        <span v-if="!indeterminate" class="mono">{{ Math.round(loadProgress * 100) }}%</span>
        <span v-else class="mono dim">离线渲染中，请勿关闭页面</span>
      </div>
    </div>

    <div v-else-if="stage === 'error'" class="veil">
      <div class="load">
        <h2>无法开始</h2>
        <p class="err">{{ errorMsg }}</p>
        <button class="nb-btn" @click="quit()">返回选曲</button>
      </div>
    </div>

    <!-- countdown -->
    <div v-if="countdown !== null && stage === 'playing'" class="countdown">
      <span>{{ countdown }}</span>
      <small v-if="!isReplay && !game.autoplay">
        {{ keybinds.map(describeKey).join(' ') }}
      </small>
    </div>

    <!-- replay / auto banner -->
    <div v-if="isReplay || game.autoplay" class="banner">
      <span class="nb-chip">{{ game.autoplay ? 'AUTO PLAY' : `REPLAY · ${game.replay?.meta.username}` }}</span>
      <span v-if="isReplay" class="nb-chip mono">
        目标 {{ game.replay?.meta.score.toLocaleString() }} ·
        {{ ((game.replay?.meta.accuracy ?? 0) * 100).toFixed(2) }}%
      </span>
      <span class="nb-chip">幽灵按键指示已开启</span>
    </div>

    <!-- multiplayer scoreboard -->
    <div v-if="isBattle" class="battle">
      <div class="names">
        <span class="me">{{ session.user?.username ?? '我' }}</span>
        <span class="delta mono" :class="{ up: diff > 0, down: diff < 0 }">
          {{ diff > 0 ? '+' : '' }}{{ diff.toLocaleString() }}
        </span>
        <span class="them">{{ realtime.opponentName ?? realtime.opponent?.username ?? '对手' }}</span>
      </div>
      <div class="vsbar">
        <i class="mine" :style="{ width: `${battleBar * 100}%` }" />
        <i class="theirs" :style="{ width: `${(1 - battleBar) * 100}%` }" />
      </div>
      <div class="scores mono">
        <span>{{ (myLive?.score ?? 0).toLocaleString() }}</span>
        <span>{{ (realtime.opponentLive?.score ?? 0).toLocaleString() }}</span>
      </div>
    </div>

    <!-- pause -->
    <div v-if="stage === 'paused'" class="veil">
      <div class="pause nb-panel">
        <h2>已暂停</h2>
        <p class="hint">暂停时进行中的长按会被判定为中断。</p>
        <button class="nb-btn primary" @click="togglePause()">继续 (Esc)</button>
        <button class="nb-btn" @click="restart()">重新开始 (`)</button>
        <button class="nb-btn ghost" @click="quit()">退出到选曲</button>
      </div>
    </div>

    <div v-if="stage === 'done'" class="veil soft">
      <div class="load">
        <h2>结算中…</h2>
        <p v-if="submitNote" :class="{ err: submitState === 'fail' }">{{ submitNote }}</p>
        <span v-if="submitState === 'sending'" class="nb-spinner" />
      </div>
    </div>

    <button v-if="stage === 'playing' && !isBattle" class="esc nb-btn sm ghost" @click="togglePause()">Esc 暂停</button>
  </div>
</template>

<style scoped>
.play {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #03040c;
}
.stage {
  position: absolute;
  inset: 0;
}

.veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(3, 4, 12, 0.88);
  backdrop-filter: blur(8px);
  z-index: 20;
}
.veil.soft {
  background: rgba(3, 4, 12, 0.6);
}
.load {
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.load h2 {
  margin: 0;
  font-size: 24px;
}
.load p {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
}
.load .err {
  color: var(--red);
  max-width: 460px;
  line-height: 1.7;
}
.bar {
  width: 320px;
  height: 5px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--cyan), var(--magenta));
  transition: width 0.15s ease;
}
.bar.indeterminate i {
  width: 38%;
  animation: nb-slide 1.3s ease-in-out infinite;
}
@keyframes nb-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(265%);
  }
}
.dim {
  color: var(--text-3);
  font-size: 11px;
}

.countdown {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  pointer-events: none;
  z-index: 15;
}
.countdown span {
  font-size: 128px;
  font-weight: 900;
  font-family: var(--mono);
  color: rgba(255, 255, 255, 0.9);
  text-shadow: 0 0 60px rgba(69, 224, 255, 0.8);
  animation: nb-pulse 1s ease-in-out infinite;
}
.countdown small {
  font-family: var(--mono);
  letter-spacing: 0.5em;
  color: var(--text-2);
  text-transform: uppercase;
}

.banner {
  position: absolute;
  left: 50%;
  top: 14px;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  z-index: 12;
  pointer-events: none;
}
.banner .nb-chip {
  background: rgba(3, 5, 16, 0.7);
  color: var(--cyan);
  border-color: rgba(69, 224, 255, 0.4);
}

.battle {
  position: absolute;
  left: 50%;
  top: 96px;
  transform: translateX(-50%);
  width: min(520px, 80vw);
  z-index: 12;
  pointer-events: none;
}
.names {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 4px;
}
.me {
  color: var(--cyan);
}
.them {
  color: var(--magenta);
}
.delta {
  font-size: 13px;
}
.delta.up {
  color: var(--green);
}
.delta.down {
  color: var(--red);
}
.vsbar {
  display: flex;
  height: 7px;
  border-radius: 4px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
}
.vsbar i {
  display: block;
  height: 100%;
  transition: width 0.2s ease;
}
.vsbar .mine {
  background: linear-gradient(90deg, rgba(69, 224, 255, 0.5), var(--cyan));
}
.vsbar .theirs {
  background: linear-gradient(90deg, var(--magenta), rgba(255, 90, 210, 0.5));
}
.scores {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-2);
  margin-top: 3px;
}

.pause {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 280px;
}
.pause h2 {
  margin: 0;
  font-size: 22px;
  text-align: center;
}
.pause .hint {
  margin: 0 0 8px;
  font-size: 11.5px;
  color: var(--text-3);
  text-align: center;
  line-height: 1.6;
}

.esc {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 12;
  opacity: 0.5;
}
.esc:hover {
  opacity: 1;
}
</style>
