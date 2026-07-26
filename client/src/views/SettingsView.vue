<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useSession } from '@/stores/session';
import { audioEngine } from '@/stores/game';
import { describeKey, normalizeKey } from '@/core/game/InputManager';
import { KEY_MODES, type KeyMode } from '@/core/types';

const session = useSession();
const audio = audioEngine();

const capturing = ref<{ keyMode: KeyMode; index: number } | null>(null);
const cfg = computed(() => session.config);

function setVolume(which: 'master' | 'music' | 'hitsound', value: number) {
  session.patchConfig({ volume: { ...cfg.value.volume, [which]: value } });
  audio.setVolumes(session.config.volume);
  if (which === 'hitsound') audio.hitsound('tap');
}

function setGfx<K extends keyof typeof cfg.value.gfx>(key: K, value: (typeof cfg.value.gfx)[K]) {
  session.patchConfig({ gfx: { ...cfg.value.gfx, [key]: value } });
}

function startCapture(keyMode: KeyMode, index: number) {
  capturing.value = { keyMode, index };
  window.addEventListener('keydown', onCapture, { capture: true, once: false });
}

function onCapture(e: KeyboardEvent) {
  if (!capturing.value) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    cancelCapture();
    return;
  }
  const { keyMode, index } = capturing.value;
  const key = normalizeKey(e.key);
  const binds = [...(cfg.value.keybinds[String(keyMode)] ?? [])];
  // A key can only own one lane per key-mode; clear any previous owner.
  for (let i = 0; i < binds.length; i++) if (binds[i] === key && i !== index) binds[i] = '';
  binds[index] = key;
  session.patchConfig({ keybinds: { ...cfg.value.keybinds, [String(keyMode)]: binds } });
  cancelCapture();
}

function cancelCapture() {
  capturing.value = null;
  window.removeEventListener('keydown', onCapture, { capture: true });
}

onBeforeUnmount(cancelCapture);

function resetKeys(keyMode: KeyMode) {
  const defaults: Record<string, string[]> = {
    '4': ['d', 'f', 'j', 'k'],
    '6': ['s', 'd', 'f', 'j', 'k', 'l'],
    '8': ['a', 's', 'd', 'f', 'j', 'k', 'l', ';'],
  };
  session.patchConfig({ keybinds: { ...cfg.value.keybinds, [String(keyMode)]: defaults[String(keyMode)] } });
}
</script>

<template>
  <div class="page">
    <header>
      <span class="nb-eyebrow">偏好与画面</span>
      <h1>设置</h1>
      <p v-if="session.isLoggedIn">已登录，设置会自动同步到账号。</p>
      <p v-else>未登录，设置保存在本机浏览器中。<RouterLink to="/auth">登录</RouterLink> 后可跨设备同步。</p>
    </header>

    <section class="nb-panel block">
      <h3>音量</h3>
      <div class="rows">
        <label v-for="k in (['master', 'music', 'hitsound'] as const)" :key="k" class="row">
          <span>{{ k === 'master' ? '主音量' : k === 'music' ? '音乐' : '打击音' }}</span>
          <input
            class="nb-range"
            type="range"
            min="0"
            max="1"
            step="0.01"
            :value="cfg.volume[k]"
            @input="setVolume(k, Number(($event.target as HTMLInputElement).value))"
          />
          <b class="mono">{{ Math.round(cfg.volume[k] * 100) }}%</b>
        </label>
      </div>
    </section>

    <section class="nb-panel block">
      <h3>游玩</h3>
      <div class="rows">
        <label class="row">
          <span>下落速度</span>
          <input
            class="nb-range"
            type="range"
            min="0.4"
            max="4"
            step="0.05"
            :value="cfg.scrollSpeed"
            @input="session.patchConfig({ scrollSpeed: Number(($event.target as HTMLInputElement).value) })"
          />
          <b class="mono">{{ cfg.scrollSpeed.toFixed(2) }}×</b>
        </label>
        <p class="hint">
          速度越快音符拖尾越长。音符从出现到判定线的时间 ≈
          <b class="mono">{{ Math.round(1100 / cfg.scrollSpeed) }}ms</b>
        </p>
      </div>
      <div class="offsets">
        <div>
          <span class="nb-label">音频偏移</span>
          <b class="mono">{{ cfg.audioOffset > 0 ? '+' : '' }}{{ cfg.audioOffset }} ms</b>
        </div>
        <div>
          <span class="nb-label">视觉偏移</span>
          <b class="mono">{{ cfg.visualOffset > 0 ? '+' : '' }}{{ cfg.visualOffset }} ms</b>
        </div>
        <RouterLink to="/calibrate" class="nb-btn sm">前往延迟校准</RouterLink>
      </div>
    </section>

    <section class="nb-panel block">
      <h3>键位</h3>
      <p class="hint">点击方格后按下想绑定的键，Esc 取消。</p>
      <div v-for="k in KEY_MODES" :key="k" class="keyrow">
        <span class="nb-chip">{{ k }}K</span>
        <button
          v-for="(bind, i) in (cfg.keybinds[String(k)] ?? [])"
          :key="i"
          class="keycap"
          :class="{ capturing: capturing?.keyMode === k && capturing?.index === i, empty: !bind }"
          @click="startCapture(k, i)"
        >
          {{ capturing?.keyMode === k && capturing?.index === i ? '…' : bind ? describeKey(bind) : '—' }}
        </button>
        <button class="nb-btn sm ghost" @click="resetKeys(k)">重置</button>
      </div>
    </section>

    <section class="nb-panel block">
      <h3>画面效果</h3>
      <div class="gfx">
        <label class="chk">
          <input type="checkbox" :checked="cfg.gfx.bloom" @change="setGfx('bloom', ($event.target as HTMLInputElement).checked)" />
          <span>Bloom 全屏辉光</span>
        </label>
        <label class="chk">
          <input
            type="checkbox"
            :checked="cfg.gfx.chromatic"
            @change="setGfx('chromatic', ($event.target as HTMLInputElement).checked)"
          />
          <span>Chromatic Aberration 色差</span>
        </label>
        <label class="chk">
          <input type="checkbox" :checked="cfg.gfx.shake" @change="setGfx('shake', ($event.target as HTMLInputElement).checked)" />
          <span>连击里程碑屏幕震动</span>
        </label>
        <label class="row wide">
          <span>粒子密度</span>
          <input
            class="nb-range"
            type="range"
            min="0"
            max="2"
            step="0.1"
            :value="cfg.gfx.particles"
            @input="setGfx('particles', Number(($event.target as HTMLInputElement).value))"
          />
          <b class="mono">{{ cfg.gfx.particles.toFixed(1) }}×</b>
        </label>
        <label class="row wide">
          <span>3D 透视</span>
          <input
            class="nb-range"
            type="range"
            min="0"
            max="1"
            step="0.02"
            :value="cfg.gfx.perspective"
            @input="setGfx('perspective', Number(($event.target as HTMLInputElement).value))"
          />
          <b class="mono">{{ Math.round(cfg.gfx.perspective * 100) }}%</b>
        </label>
      </div>
      <p class="hint">
        3D 透视把轨道倾斜成向消失点收拢的跑道，音符随距离缩放 —— 这是真正的透视除法，只作用于呈现，
        判定时间轴完全不受影响。调到 0 即为传统的平面下落式。数值越高纵深感越强，但远处音符也越密集，
        高速谱面建议 40%–60%。
      </p>
      <p class="hint">
        后处理由 WebGL 完成（亮度提取 → 两级高斯模糊 → 合成时做径向色差）。若设备不支持 WebGL 会自动退回纯 Canvas2D 输出，
        游戏仍可正常进行，只是没有辉光与色差。
      </p>
    </section>
  </div>
</template>

<style scoped>
.page {
  max-width: 880px;
  margin: 0 auto;
  padding: 26px 22px 60px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
header h1 {
  margin: 5px 0 8px;
  font-size: 28px;
}
header p {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
}
.block {
  padding: 20px;
}
.block h3 {
  margin: 0 0 14px;
  font-size: 13px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-3);
}
.rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row {
  display: grid;
  grid-template-columns: 96px 1fr 62px;
  align-items: center;
  gap: 12px;
  font-size: 13px;
}
.row.wide {
  grid-template-columns: 96px 1fr 62px;
}
.row b {
  text-align: right;
  color: var(--cyan);
}
.hint {
  margin: 12px 0 0;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.8;
}
.offsets {
  display: flex;
  gap: 26px;
  align-items: center;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--stroke);
  flex-wrap: wrap;
}
.offsets div {
  display: flex;
  flex-direction: column;
}
.offsets b {
  font-size: 16px;
}

.keyrow {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 9px;
  flex-wrap: wrap;
}
.keycap {
  width: 42px;
  height: 40px;
  border-radius: 8px;
  border: 1px solid var(--stroke);
  border-bottom-width: 2px;
  background: rgba(20, 26, 52, 0.85);
  color: var(--text-1);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.13s ease;
}
.keycap:hover {
  border-color: var(--stroke-strong);
}
.keycap.capturing {
  border-color: var(--cyan);
  color: var(--cyan);
  box-shadow: 0 0 0 3px rgba(69, 224, 255, 0.18);
}
.keycap.empty {
  color: var(--text-3);
}

.gfx {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.chk {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13px;
  cursor: pointer;
}
</style>
