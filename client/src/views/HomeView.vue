<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '@/api/client';
import { useSession } from '@/stores/session';
import { loadProgress, LESSONS } from '@/core/tutorial/lessons';

const session = useSession();
const stats = ref<{ users: number; charts: number; scores: number; online: number } | null>(null);
const offline = ref(false);
const tutorialDone = ref(-1);

onMounted(async () => {
  tutorialDone.value = loadProgress();
  try {
    const h = await api.health();
    stats.value = { users: h.users, charts: h.charts, scores: h.scores, online: h.online };
  } catch {
    offline.value = true;
  }
});

/** Deterministic note pattern for the decorative runway. */
const demoNotes = Array.from({ length: 4 }, (_, lane) =>
  Array.from({ length: 5 }, (_, i) => ({
    delay: ((lane * 0.37 + i * 0.82) % 3.6).toFixed(2),
    hold: (lane + i) % 5 === 2,
  })),
);

const features = [
  { icon: '◈', title: '2.5D 下落轨道', body: '轨道向消失点收拢，音符随距离缩放，判定线横跨近平面 —— 真正的透视除法，而不是简单斜切。' },
  { icon: '♪', title: '毫秒级音画同步', body: '判定时钟直接取自 AudioContext.currentTime，按键采用事件原始时间戳，误差远低于一帧。' },
  { icon: '⌁', title: '任意音乐自动成谱', body: '对数幅度谱通量 onset 检测 + 频谱质心分轨，上传 MP3 即可生成可玩谱面。' },
  { icon: '⊞', title: '可视化谱面编辑器', body: '波形轨道、节拍网格、拖拽放置、吸附对齐、BPM 检测，导出 JSON 直接开玩。' },
  { icon: '✦', title: '五级判定与 Mods', body: 'Perfect ±16ms 起步，OD 调节松紧；加速 / 减速 / Hidden / Mirror 各自影响分数倍率。' },
  { icon: '▶', title: '回放与实时对战', body: '完整输入流可逐帧回放；WebSocket 双人房间由服务端下发绝对时间戳，两端同时起跑。' },
];
</script>

<template>
  <div class="home">
    <!-- ------------------------------- hero ------------------------------- -->
    <section class="hero">
      <div class="hero-copy">
        <span class="nb-chip accent nb-rise" style="--i: 0">Web Audio · Canvas 2.5D · WebGL 后处理</span>

        <h1 class="nb-display nb-rise" style="--i: 1">
          <span class="l1">NEON</span><span class="l2">BEAT</span>
        </h1>

        <p class="tagline nb-rise" style="--i: 2">
          一个完整的全栈音乐节奏游戏。<br />
          4K / 6K / 8K 三种键位，单点 · 长按 · 跨轨滑键，
          自动谱面生成、可视化编辑器、全球排行榜与实时对战。
        </p>

        <div class="cta nb-rise" style="--i: 3">
          <RouterLink to="/tutorial" class="nb-btn primary lg">
            {{ tutorialDone >= LESSONS.length - 1 ? '重温新手教程' : tutorialDone >= 0 ? '继续新手教程' : '从新手教程开始' }}
          </RouterLink>
          <RouterLink to="/songs" class="nb-btn lg">直接选曲</RouterLink>
          <RouterLink v-if="!session.isLoggedIn" to="/auth" class="nb-btn lg ghost">登录以提交成绩</RouterLink>
        </div>

        <div v-if="tutorialDone >= 0 && tutorialDone < LESSONS.length - 1" class="progress nb-rise" style="--i: 4">
          <div class="pbar"><i :style="{ width: `${((tutorialDone + 1) / LESSONS.length) * 100}%` }" /></div>
          <span>教程进度 {{ tutorialDone + 1 }} / {{ LESSONS.length }}</span>
        </div>

        <div v-if="stats" class="stats nb-rise" style="--i: 5">
          <div class="nb-stat"><b class="mono">{{ stats.charts }}</b><span>谱面</span></div>
          <div class="nb-stat"><b class="mono">{{ stats.users }}</b><span>玩家</span></div>
          <div class="nb-stat"><b class="mono">{{ stats.scores }}</b><span>成绩</span></div>
          <div class="nb-stat"><b class="mono">{{ stats.online }}</b><span>在线</span></div>
        </div>
        <p v-else-if="offline" class="warn nb-rise" style="--i: 5">
          后端未连接 —— 请在另一个终端运行 <code>npm run dev:server</code>
        </p>
      </div>

      <!-- Decorative CSS-3D runway: the same geometry the game renders, for free. -->
      <div class="preview nb-rise" style="--i: 3" aria-hidden="true">
        <div class="runway-wrap">
          <div class="runway">
            <div v-for="(lane, li) in demoNotes" :key="li" class="lane">
              <span
                v-for="(n, ni) in lane"
                :key="ni"
                class="note"
                :class="{ hold: n.hold }"
                :style="{ animationDelay: `-${n.delay}s` }"
              />
            </div>
          </div>
          <div class="judge-line" />
          <div class="receptors">
            <span v-for="i in 4" :key="i" />
          </div>
          <div class="horizon-glow" />
        </div>
        <div class="preview-hud">
          <span class="mono combo">328</span>
          <span class="lbl">COMBO</span>
        </div>
      </div>
    </section>

    <!-- ----------------------------- quick start --------------------------- -->
    <section class="quick">
      <RouterLink to="/tutorial" class="qcard nb-card nb-rise" style="--i: 0">
        <span class="qi">①</span>
        <b>新手教程</b>
        <p>七节互动课程，从看懂判定线到打通综合实战。零基础也能上手。</p>
        <span class="qgo">开始学习 →</span>
      </RouterLink>
      <RouterLink to="/songs" class="qcard nb-card nb-rise" style="--i: 1">
        <span class="qi">②</span>
        <b>挑选曲目</b>
        <p>6 首内置曲、Beginner 到 Extra 共 6 档难度，全部由程序合成，无需下载素材。</p>
        <span class="qgo">进入选曲 →</span>
      </RouterLink>
      <RouterLink to="/editor" class="qcard nb-card nb-rise" style="--i: 2">
        <span class="qi">③</span>
        <b>用你的音乐</b>
        <p>上传任意 MP3 / WAV，自动分析节拍与 onset 生成谱面，再用编辑器微调。</p>
        <span class="qgo">打开编辑器 →</span>
      </RouterLink>
    </section>

    <!-- ------------------------------ features ----------------------------- -->
    <section class="grid">
      <article v-for="(f, i) in features" :key="f.title" class="fcard nb-card nb-rise" :style="{ '--i': i }">
        <span class="icon">{{ f.icon }}</span>
        <h3>{{ f.title }}</h3>
        <p>{{ f.body }}</p>
      </article>
    </section>

    <!-- -------------------------------- keys ------------------------------- -->
    <section class="keys nb-panel">
      <div class="keys-head">
        <div>
          <span class="nb-eyebrow">操作</span>
          <h3>默认键位</h3>
        </div>
        <RouterLink to="/settings" class="nb-btn sm ghost">自定义键位</RouterLink>
      </div>
      <div class="keyrows">
        <div><span class="nb-chip accent">4K</span><kbd>D</kbd><kbd>F</kbd><kbd>J</kbd><kbd>K</kbd></div>
        <div>
          <span class="nb-chip accent">6K</span><kbd>S</kbd><kbd>D</kbd><kbd>F</kbd><kbd>J</kbd><kbd>K</kbd><kbd>L</kbd>
        </div>
        <div>
          <span class="nb-chip accent">8K</span><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><kbd>F</kbd><kbd>J</kbd>
          <kbd>K</kbd><kbd>L</kbd><kbd>;</kbd>
        </div>
      </div>
      <p class="hint">
        游戏内 <kbd class="mini">Esc</kbd> 暂停 · <kbd class="mini">`</kbd> 重开 · <kbd class="mini">空格</kbd> 跳过前奏。
        触屏可直接点击轨道，横向拖动即为滑键。首次游玩建议先做一次
        <RouterLink to="/calibrate">延迟校准</RouterLink>。
      </p>
    </section>
  </div>
</template>

<style scoped>
.home {
  max-width: 1220px;
  margin: 0 auto;
  padding: 20px 24px 80px;
}

/* --------------------------------- hero ---------------------------------- */

.hero {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  gap: 40px;
  align-items: center;
  padding: 40px 0 56px;
}
.hero-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 20px;
}

h1 {
  font-size: clamp(52px, 8.5vw, 108px);
  letter-spacing: 0.01em;
  margin: 0;
}
.l1 {
  color: #dff6ff;
  text-shadow: 0 0 46px rgba(69, 224, 255, 0.55);
}
.l2 {
  background: linear-gradient(120deg, var(--violet), var(--magenta));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 0 34px rgba(255, 90, 210, 0.4));
}

.tagline {
  margin: 0;
  color: var(--text-2);
  font-size: 14.5px;
  line-height: 1.85;
  max-width: 500px;
}

.cta {
  display: flex;
  gap: 11px;
  flex-wrap: wrap;
}

.progress {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-3);
}
.pbar {
  width: 160px;
  height: 5px;
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}
.pbar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent-grad);
}

.stats {
  display: flex;
  gap: 34px;
  padding-top: 6px;
}
.warn {
  margin: 0;
  color: var(--gold);
  font-size: 13px;
}
.warn code {
  background: rgba(255, 215, 106, 0.12);
  padding: 2px 7px;
  border-radius: var(--r-xs);
  font-family: var(--mono);
}

/* ----------------------------- 3D runway preview -------------------------- */

.preview {
  position: relative;
  height: 440px;
}
.runway-wrap {
  position: absolute;
  inset: 0;
  perspective: 620px;
  perspective-origin: 50% 26%;
  overflow: hidden;
  border-radius: var(--r-xl);
  background: radial-gradient(120% 90% at 50% 0%, rgba(20, 30, 70, 0.55), rgba(3, 5, 14, 0.9));
  border: 1px solid var(--stroke);
  box-shadow: var(--e3);
  mask-image: linear-gradient(180deg, transparent 0%, #000 22%, #000 100%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 22%, #000 100%);
}
.runway {
  position: absolute;
  left: 12%;
  right: 12%;
  top: -6%;
  height: 116%;
  display: flex;
  gap: 5px;
  transform: rotateX(60deg);
  transform-origin: 50% 100%;
}
.lane {
  position: relative;
  flex: 1;
  overflow: hidden;
  background: linear-gradient(180deg, rgba(120, 170, 255, 0.02), rgba(120, 170, 255, 0.11));
  border-left: 1px solid rgba(150, 190, 255, 0.14);
  border-right: 1px solid rgba(150, 190, 255, 0.14);
}
.note {
  position: absolute;
  left: 7%;
  right: 7%;
  height: 20px;
  border-radius: 4px;
  background: linear-gradient(180deg, #eafaff, #45e0ff 45%, #1f9fc4);
  box-shadow: 0 0 22px rgba(69, 224, 255, 0.75);
  animation: nb-fall 3.6s linear infinite;
}
.note.hold {
  height: 84px;
  background: linear-gradient(180deg, #ffe9ff, rgba(255, 90, 210, 0.72) 22%, rgba(255, 90, 210, 0.28));
  box-shadow: 0 0 26px rgba(255, 90, 210, 0.6);
}
.lane:nth-child(2) .note {
  background: linear-gradient(180deg, #f0ecff, #9d7bff 45%, #5a3fd0);
  box-shadow: 0 0 22px rgba(157, 123, 255, 0.7);
}
.lane:nth-child(3) .note {
  background: linear-gradient(180deg, #ffeaf8, #ff5ad2 45%, #b52d92);
  box-shadow: 0 0 22px rgba(255, 90, 210, 0.7);
}
@keyframes nb-fall {
  from {
    top: -10%;
  }
  to {
    top: 108%;
  }
}

.judge-line {
  position: absolute;
  left: 4%;
  right: 4%;
  bottom: 15%;
  height: 3px;
  border-radius: 3px;
  background: linear-gradient(90deg, transparent, #dffaff 18%, #fff 50%, #dffaff 82%, transparent);
  box-shadow: 0 0 30px rgba(69, 224, 255, 0.95), 0 0 70px rgba(69, 224, 255, 0.55);
  animation: nb-breathe 1.4s var(--ease-in-out) infinite;
}
@keyframes nb-breathe {
  0%, 100% { opacity: 0.75; transform: scaleY(1); }
  12% { opacity: 1; transform: scaleY(2.1); }
}
.receptors {
  position: absolute;
  left: 9%;
  right: 9%;
  bottom: 12.6%;
  display: flex;
  gap: 9px;
}
.receptors span {
  flex: 1;
  height: 13px;
  border-radius: 4px;
  border: 1px solid rgba(150, 210, 255, 0.5);
  background: rgba(69, 224, 255, 0.07);
}
.horizon-glow {
  position: absolute;
  left: 0;
  right: 0;
  top: 16%;
  height: 130px;
  background: radial-gradient(60% 100% at 50% 100%, rgba(120, 190, 255, 0.3), transparent 70%);
  pointer-events: none;
}

.preview-hud {
  position: absolute;
  left: 50%;
  top: 34%;
  transform: translateX(-50%);
  text-align: center;
  pointer-events: none;
}
.preview-hud .combo {
  display: block;
  font-size: 46px;
  font-weight: 800;
  color: #fff3cf;
  text-shadow: 0 0 32px rgba(255, 200, 90, 0.85);
}
.preview-hud .lbl {
  font-size: 10px;
  letter-spacing: 0.4em;
  color: rgba(255, 226, 160, 0.7);
}

/* ------------------------------- quick start ------------------------------ */

.quick {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 14px;
  margin-bottom: 16px;
}
.qcard {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  color: inherit;
}
.qcard:hover {
  text-decoration: none;
}
.qi {
  font-size: 19px;
  color: var(--cyan);
  font-weight: 800;
}
.qcard b {
  font-size: 16px;
}
.qcard p {
  margin: 0;
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.7;
  flex: 1;
}
.qgo {
  font-size: 12px;
  font-weight: 700;
  color: var(--cyan);
  transition: transform var(--t) var(--ease);
}
.qcard:hover .qgo {
  transform: translateX(4px);
}

/* -------------------------------- features -------------------------------- */

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(272px, 1fr));
  gap: 14px;
  margin-bottom: 16px;
}
.fcard {
  padding: 22px;
}
.fcard .icon {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--r-sm);
  background: var(--accent-grad-soft);
  border: 1px solid var(--stroke);
  color: var(--cyan);
  font-size: 16px;
}
.fcard h3 {
  margin: 12px 0 8px;
  font-size: 15px;
}
.fcard p {
  margin: 0;
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.75;
}

/* ---------------------------------- keys ---------------------------------- */

.keys {
  padding: 24px;
}
.keys-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 18px;
}
.keys-head h3 {
  margin: 4px 0 0;
  font-size: 16px;
}
.keyrows {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.keyrows > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
kbd {
  display: inline-grid;
  place-items: center;
  min-width: 34px;
  height: 34px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  border: 1px solid var(--stroke-strong);
  border-bottom-width: 3px;
  background: linear-gradient(180deg, rgba(40, 50, 90, 0.85), rgba(16, 22, 45, 0.9));
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 800;
  box-shadow: var(--e1);
}
kbd.mini {
  min-width: 0;
  height: 22px;
  padding: 0 7px;
  font-size: 11px;
  border-bottom-width: 2px;
}
.hint {
  margin: 18px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--stroke);
  color: var(--text-3);
  font-size: 12.5px;
  line-height: 2;
}

@media (max-width: 980px) {
  .hero {
    grid-template-columns: 1fr;
    gap: 28px;
  }
  .preview {
    height: 320px;
  }
}
</style>
