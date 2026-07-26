<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ParticleSystem } from '@/core/render/ParticleSystem';

const props = withDefaults(
  defineProps<{
    /** SS/S get fireworks + light columns, lower ranks get a calm drift */
    rank: string;
    density?: number;
  }>(),
  { density: 1 },
);

const canvas = ref<HTMLCanvasElement | null>(null);
let raf = 0;
let ctx: CanvasRenderingContext2D | null = null;
const particles = new ParticleSystem();
let last = 0;
let t = 0;
let nextFirework = 0.35;
let dpr = 1;

const HUES: Record<string, number> = { SS: 46, S: 50, A: 145, B: 195, C: 275, D: 348 };

function resize() {
  const el = canvas.value;
  if (!el) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const r = el.getBoundingClientRect();
  el.width = Math.max(2, Math.round(r.width * dpr));
  el.height = Math.max(2, Math.round(r.height * dpr));
}

function loop(now: number) {
  raf = requestAnimationFrame(loop);
  const el = canvas.value;
  if (!el || !ctx) return;
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
  last = now;
  t += dt;

  const celebrate = props.rank === 'SS' || props.rank === 'S';
  const hue = HUES[props.rank] ?? 200;
  particles.density = props.density;

  if (celebrate) {
    nextFirework -= dt;
    if (nextFirework <= 0) {
      nextFirework = props.rank === 'SS' ? 0.45 + Math.random() * 0.4 : 0.9 + Math.random() * 0.8;
      particles.firework(
        el.width * (0.12 + Math.random() * 0.76),
        el.height * (0.12 + Math.random() * 0.4),
        hue + Math.random() * 40 - 20,
      );
    }
  }

  particles.update(dt);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, el.width, el.height);

  // Light columns sweeping behind the panel.
  if (celebrate) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 8; i++) {
      const x = (el.width / 9) * (i + 1) + Math.sin(t * 0.55 + i * 1.3) * 30 * dpr;
      const w = (20 + Math.sin(t * 1.6 + i * 2) * 11) * dpr;
      const g = ctx.createLinearGradient(0, el.height, 0, 0);
      g.addColorStop(0, `hsla(${hue + i * 7}, 100%, 70%, 0.14)`);
      g.addColorStop(1, `hsla(${hue + i * 7}, 100%, 70%, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - w / 2, 0, w, el.height);
    }
    ctx.restore();
  }

  particles.draw(ctx);
}

onMounted(() => {
  const el = canvas.value!;
  ctx = el.getContext('2d');
  resize();
  window.addEventListener('resize', resize);
  // A burst on entry so the screen lands with impact.
  if (props.rank === 'SS' || props.rank === 'S') {
    for (let i = 0; i < 3; i++) {
      particles.firework(el.width * (0.25 + i * 0.25), el.height * (0.2 + Math.random() * 0.2), HUES[props.rank] ?? 46);
    }
  }
  raf = requestAnimationFrame(loop);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('resize', resize);
});
</script>

<template>
  <canvas ref="canvas" class="celebration" />
</template>

<style scoped>
.celebration {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
