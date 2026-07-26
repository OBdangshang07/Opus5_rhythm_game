<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { audioEngine } from '@/stores/game';
import { useSession } from '@/stores/session';
import { GameEngine, type PlayResult } from '@/core/game/GameEngine';
import { describeKey, InputManager } from '@/core/game/InputManager';
import { Renderer } from '@/core/render/Renderer';
import {
  evaluate,
  LESSONS,
  lessonChart,
  loadProgress,
  resetProgress,
  saveProgress,
  type Lesson,
  type LessonOutcome,
} from '@/core/tutorial/lessons';

const router = useRouter();
const session = useSession();
const audio = audioEngine();

type Phase = 'loading' | 'brief' | 'countdown' | 'playing' | 'debrief' | 'done' | 'error';

const phase = ref<Phase>('loading');
const index = ref(0);
const cleared = ref(-1);
const loadLabel = ref('准备音频');
const indeterminate = ref(false);
const loadProgressFrac = ref(0);
const errorMsg = ref<string | null>(null);
const countdown = ref<number | null>(null);
const outcome = ref<LessonOutcome | null>(null);
const result = shallowRef<PlayResult | null>(null);

const stageEl = ref<HTMLDivElement | null>(null);
const engineRef = shallowRef<GameEngine | null>(null);
let renderer: Renderer | null = null;
let input: InputManager | null = null;
let raf = 0;
let resizeObs: ResizeObserver | null = null;
let finishing = false;

const lesson = computed<Lesson>(() => LESSONS[index.value]);
const keybinds = computed(() => session.config.keybinds['4'] ?? ['d', 'f', 'j', 'k']);
const isLast = computed(() => index.value === LESSONS.length - 1);

/* -------------------------------- lifecycle ------------------------------- */

onMounted(async () => {
  cleared.value = loadProgress();
  index.value = Math.min(cleared.value + 1, LESSONS.length - 1);
  try {
    await audio.unlock();
    await audio.loadUrl(
      'builtin:first-steps',
      (f) => (loadProgressFrac.value = f),
      (stage) => {
        indeterminate.value = stage === 'rendering';
        loadLabel.value =
          stage === 'rendering' ? '首次合成教学音轨（完成后会缓存到本地）' : '读取已缓存的教学音轨';
      },
    );
    audio.setVolumes(session.config.volume);
    indeterminate.value = false;
    phase.value = 'brief';
  } catch (err) {
    errorMsg.value = (err as Error).message;
    phase.value = 'error';
  }
});

onBeforeUnmount(teardown);

function teardown() {
  cancelAnimationFrame(raf);
  raf = 0;
  input?.detach();
  input = null;
  resizeObs?.disconnect();
  resizeObs = null;
  engineRef.value?.abort();
  engineRef.value = null;
  renderer?.dispose();
  renderer = null;
  audio.stop();
  audio.setRate(1);
}

/* ---------------------------------- play ---------------------------------- */

async function startLesson() {
  const l = lesson.value;
  teardown();
  finishing = false;
  outcome.value = null;
  result.value = null;
  phase.value = 'countdown';

  // Wait a tick so the stage element exists before the renderer measures it.
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  const host = stageEl.value;
  if (!host) return;

  const chart = lessonChart(l);
  const engine = new GameEngine({
    chart,
    mods: [],
    config: { ...session.config, scrollSpeed: l.scrollSpeed },
    audio,
    autoplay: !!l.demo,
    leadInMs: 2600,
  });
  engineRef.value = engine;

  renderer = new Renderer(host, l.keyMode, {
    bloom: session.config.gfx.bloom,
    chromatic: session.config.gfx.chromatic,
    particles: session.config.gfx.particles,
    shake: session.config.gfx.shake,
    perspective: session.config.gfx.perspective,
  });
  resizeObs = new ResizeObserver(() => renderer?.resize(l.keyMode));
  resizeObs.observe(host);

  input = new InputManager(l.keyMode, l.demo ? [] : keybinds.value);
  if (!l.demo) {
    input.onLane = (e) => (e.down ? engine.inputDown(e.lane, e.perfTime) : engine.inputUp(e.lane, e.perfTime));
  }
  input.onPause = quitToBrief;
  input.onRestart = () => void startLesson();
  input.attach(renderer.output, (x) => renderer!.laneAtClientX(x));

  engine.start();
  phase.value = 'playing';
  loop();
}

function loop() {
  raf = requestAnimationFrame(loop);
  const engine = engineRef.value;
  if (!engine || !renderer) return;
  engine.update();
  countdown.value = engine.songTime < -80 ? Math.ceil(-engine.songTime / 1000) : null;
  renderer.frame(engine, audio.isPlaying ? audio.spectrum() : null);

  if (engine.state === 'finished' && !finishing) {
    finishing = true;
    finish(engine.result());
  }
}

function finish(r: PlayResult) {
  result.value = r;
  const o = evaluate(lesson.value, r);
  outcome.value = o;
  if (o.passed) {
    saveProgress(index.value);
    cleared.value = Math.max(cleared.value, index.value);
  }
  cancelAnimationFrame(raf);
  raf = 0;
  input?.detach();
  input = null;
  audio.stop();
  phase.value = 'debrief';
}

function quitToBrief() {
  teardown();
  phase.value = 'brief';
}

function next() {
  if (isLast.value) {
    phase.value = 'done';
    return;
  }
  index.value += 1;
  phase.value = 'brief';
}

function pick(i: number) {
  if (i > cleared.value + 1) return;
  index.value = i;
  phase.value = 'brief';
  teardown();
}

function restartAll() {
  resetProgress();
  cleared.value = -1;
  index.value = 0;
  phase.value = 'brief';
}

const accuracyPct = computed(() => ((result.value?.accuracy ?? 0) * 100).toFixed(1));
</script>

<template>
  <div class="tutorial">
    <div ref="stageEl" class="stage" :class="{ live: phase === 'countdown' || phase === 'playing' }" />

    <!-- ------------------------------ loading ------------------------------ -->
    <div v-if="phase === 'loading' || phase === 'error'" class="veil">
      <div class="load nb-panel">
        <span class="nb-eyebrow">新手教程</span>
        <h2>{{ phase === 'error' ? '无法开始' : '正在准备' }}</h2>
        <p v-if="phase === 'error'" class="err">{{ errorMsg }}</p>
        <template v-else>
          <p class="nb-sub">{{ loadLabel }}</p>
          <div class="bar" :class="{ indeterminate }">
            <i :style="indeterminate ? undefined : { width: `${Math.round(loadProgressFrac * 100)}%` }" />
          </div>
        </template>
        <RouterLink v-if="phase === 'error'" to="/" class="nb-btn">返回首页</RouterLink>
      </div>
    </div>

    <!-- ------------------------------- brief ------------------------------- -->
    <div v-else-if="phase === 'brief'" class="veil scrollable">
      <div class="brief">
        <aside class="syllabus nb-panel">
          <span class="nb-eyebrow">课程</span>
          <button
            v-for="(l, i) in LESSONS"
            :key="l.id"
            class="lesson-row"
            :class="{ current: i === index, done: i <= cleared, locked: i > cleared + 1 }"
            @click="pick(i)"
          >
            <span class="tick">{{ i <= cleared ? '✓' : i > cleared + 1 ? '🔒' : i + 1 }}</span>
            <span class="lt">{{ l.title.replace(/^第 \d+ 课 · /, '') }}</span>
          </button>
          <div class="syl-foot">
            <span class="nb-chip">{{ cleared + 1 }} / {{ LESSONS.length }} 已完成</span>
            <button class="nb-btn sm ghost" @click="restartAll()">重学</button>
          </div>
        </aside>

        <section class="card nb-panel nb-sheen">
          <span class="nb-eyebrow">{{ lesson.title }}</span>
          <h1 class="nb-display">{{ lesson.goal }}</h1>
          <p class="detail">{{ lesson.detail }}</p>

          <ul class="tips">
            <li v-for="t in lesson.tips" :key="t"><span class="bullet" />{{ t }}</li>
          </ul>

          <div class="keys">
            <span class="nb-label" style="margin: 0">本课键位</span>
            <div class="keycaps">
              <kbd v-for="(k, i) in keybinds" :key="i">{{ describeKey(k) }}</kbd>
            </div>
          </div>

          <div class="brief-actions">
            <button class="nb-btn primary lg" @click="startLesson()">
              {{ lesson.demo ? '播放演示' : '开始练习' }}
            </button>
            <RouterLink to="/songs" class="nb-btn ghost">跳过教程，直接选曲</RouterLink>
          </div>
        </section>
      </div>
    </div>

    <!-- ----------------------------- countdown ---------------------------- -->
    <div v-if="countdown !== null && (phase === 'playing' || phase === 'countdown')" class="countdown">
      <span>{{ countdown }}</span>
      <small>{{ lesson.goal }}</small>
    </div>

    <!-- -------------------------- in-play coaching ------------------------ -->
    <div v-if="phase === 'playing'" class="coach">
      <span class="nb-chip accent">{{ lesson.title }}</span>
      <span class="nb-chip">{{ lesson.goal }}</span>
      <span v-if="lesson.demo" class="nb-chip gold">自动演示中</span>
      <button class="nb-btn sm ghost" @click="quitToBrief()">Esc 退出</button>
    </div>

    <!-- ------------------------------ debrief ----------------------------- -->
    <div v-if="phase === 'debrief'" class="veil">
      <div class="card debrief nb-panel nb-sheen">
        <span class="nb-eyebrow">{{ lesson.title }}</span>
        <h2 :class="outcome?.passed ? 'ok' : 'no'">
          {{ outcome?.passed ? '通过！' : '再试一次' }}
        </h2>
        <p class="reason">{{ outcome?.reason }}</p>

        <div v-if="result" class="scores">
          <div class="nb-stat"><b class="mono">{{ accuracyPct }}%</b><span>准确率</span></div>
          <div class="nb-stat"><b class="mono">{{ result.maxCombo }}</b><span>最大连击</span></div>
          <div class="nb-stat"><b class="mono" style="color: var(--gold)">{{ result.counts.perfect }}</b><span>Perfect</span></div>
          <div class="nb-stat"><b class="mono" style="color: var(--red)">{{ result.counts.miss }}</b><span>Miss</span></div>
        </div>

        <p v-if="result && Math.abs(result.timing.mean) > 18" class="hint">
          你平均{{ result.timing.mean > 0 ? '偏晚' : '偏早' }} {{ Math.abs(result.timing.mean).toFixed(0) }}ms —
          这多半是设备延迟造成的，去<RouterLink to="/calibrate">校准</RouterLink>调一下会舒服很多。
        </p>

        <div class="brief-actions">
          <button v-if="outcome?.passed" class="nb-btn primary lg" @click="next()">
            {{ isLast ? '完成教程' : '下一课' }}
          </button>
          <button class="nb-btn" @click="startLesson()">再练一次</button>
          <button class="nb-btn ghost" @click="quitToBrief()">返回课程列表</button>
        </div>
      </div>
    </div>

    <!-- ------------------------------- done ------------------------------- -->
    <div v-if="phase === 'done'" class="veil">
      <div class="card finale nb-panel nb-sheen">
        <span class="nb-eyebrow">全部完成</span>
        <h1 class="nb-display nb-grad-text">教程毕业</h1>
        <p class="nb-sub">
          你已经掌握了单点、长按、滑键与判定精度。<br />
          建议从 <b>First Steps · Beginner</b> 开始，逐步挑战更高难度。
        </p>
        <div class="brief-actions">
          <button class="nb-btn primary lg" @click="router.push('/songs')">去选曲</button>
          <button class="nb-btn" @click="router.push('/calibrate')">先做延迟校准</button>
          <button class="nb-btn ghost" @click="restartAll()">重学一遍</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tutorial {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #03040c;
}
.stage {
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 0.3s var(--ease);
}
.stage.live {
  opacity: 1;
}

.veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: radial-gradient(120% 90% at 50% 0%, rgba(12, 18, 44, 0.94), rgba(3, 4, 12, 0.97));
  backdrop-filter: blur(10px);
  z-index: 20;
}
.veil.scrollable {
  overflow-y: auto;
  align-items: start;
  padding-top: 40px;
}

.load {
  padding: 30px 34px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-width: 340px;
}
.load h2 {
  font-size: 22px;
}
.bar {
  width: 300px;
  height: 5px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent-grad);
  transition: width 0.15s var(--ease);
}
.bar.indeterminate i {
  width: 38%;
  animation: nb-slide 1.3s ease-in-out infinite;
}
@keyframes nb-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(265%); }
}
.err {
  color: var(--red);
  max-width: 420px;
  line-height: 1.7;
}

/* ------------------------------- brief layout ----------------------------- */

.brief {
  display: grid;
  grid-template-columns: 270px minmax(0, 620px);
  gap: 18px;
  width: 100%;
  max-width: 920px;
  margin: auto;
}

.syllabus {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-self: start;
}
.lesson-row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 9px 11px;
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
  font-size: 13px;
  transition: all var(--t-fast) var(--ease);
}
.lesson-row:hover:not(.locked) {
  background: rgba(140, 175, 255, 0.08);
  color: var(--text-1);
}
.lesson-row.current {
  background: rgba(69, 224, 255, 0.12);
  border-color: rgba(69, 224, 255, 0.35);
  color: var(--text-1);
}
.lesson-row.locked {
  opacity: 0.36;
  cursor: not-allowed;
}
.tick {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  font-size: 11px;
  font-weight: 800;
  flex: none;
}
.lesson-row.done .tick {
  background: rgba(94, 242, 176, 0.16);
  color: var(--green);
}
.lt {
  flex: 1;
}
.syl-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--stroke);
}

.card {
  padding: 30px 34px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.card h1 {
  font-size: clamp(24px, 3.4vw, 34px);
  margin: 0;
}
.detail {
  margin: 0;
  color: var(--text-2);
  font-size: 14px;
  line-height: 1.85;
}
.tips {
  list-style: none;
  margin: 0;
  padding: 16px 18px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid var(--stroke);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.tips li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 13px;
  color: var(--text-2);
}
.bullet {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cyan);
  box-shadow: 0 0 8px var(--cyan);
  flex: none;
  transform: translateY(-2px);
}

.keys {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.keycaps {
  display: flex;
  gap: 7px;
}
kbd {
  display: inline-grid;
  place-items: center;
  min-width: 38px;
  height: 38px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  border: 1px solid var(--stroke-strong);
  border-bottom-width: 3px;
  background: linear-gradient(180deg, rgba(40, 50, 90, 0.9), rgba(18, 24, 48, 0.9));
  font-family: var(--mono);
  font-size: 13px;
  font-weight: 800;
  box-shadow: var(--e1);
}

.brief-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 4px;
}

/* -------------------------------- in-play -------------------------------- */

.countdown {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  pointer-events: none;
  z-index: 15;
}
.countdown span {
  font-family: var(--mono);
  font-size: 120px;
  font-weight: 900;
  color: rgba(255, 255, 255, 0.94);
  text-shadow: 0 0 70px rgba(69, 224, 255, 0.85);
  animation: nb-pulse 1s ease-in-out infinite;
}
.countdown small {
  font-size: 15px;
  letter-spacing: 0.1em;
  color: var(--text-2);
}

.coach {
  position: absolute;
  left: 50%;
  top: 16px;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  align-items: center;
  z-index: 14;
  background: rgba(3, 5, 14, 0.66);
  backdrop-filter: blur(12px);
  padding: 7px 9px;
  border-radius: var(--r-pill);
  border: 1px solid var(--stroke);
}

/* -------------------------------- debrief -------------------------------- */

.debrief,
.finale {
  max-width: 540px;
  text-align: center;
  align-items: center;
}
.debrief h2 {
  font-size: 30px;
}
.debrief h2.ok {
  color: var(--green);
}
.debrief h2.no {
  color: var(--amber);
}
.reason {
  margin: 0;
  color: var(--text-2);
  font-size: 13.5px;
}
.scores {
  display: flex;
  gap: 28px;
  justify-content: center;
  padding: 16px 0;
  width: 100%;
  border-top: 1px solid var(--stroke);
  border-bottom: 1px solid var(--stroke);
}
.scores .nb-stat {
  align-items: center;
}
.hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--gold);
  line-height: 1.8;
}
.finale h1 {
  font-size: clamp(34px, 6vw, 56px);
}

@media (max-width: 820px) {
  .brief {
    grid-template-columns: 1fr;
  }
  .card {
    padding: 24px;
  }
}
</style>
