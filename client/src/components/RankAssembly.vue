<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { clamp, TAU } from '@/core/types';

/**
 * The rank letter literally assembles out of particles.
 *
 * The glyph is rasterised once into an offscreen canvas, the opaque pixels become target
 * positions, and one particle per target flies in from a random point on a surrounding
 * circle with a staggered delay. Once every particle has landed the crisp glyph fades in
 * over the top, so the final frame is sharp text rather than a cloud of dots.
 */
const props = withDefaults(defineProps<{ rank: string; color: string; size?: number }>(), { size: 260 });

const canvas = ref<HTMLCanvasElement | null>(null);
let raf = 0;
let dpr = 1;

interface Dot {
  x: number;
  y: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  delay: number;
  hue: number;
}

let dots: Dot[] = [];
let start = 0;
const ASSEMBLE_MS = 1150;
const HOLD_MS = 260;

function rasterise(width: number, height: number): { x: number; y: number }[] {
  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  const c = off.getContext('2d')!;
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const fontSize = Math.round(height * 0.86);
  c.font = `900 ${fontSize}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
  c.fillText(props.rank, width / 2, height / 2 + fontSize * 0.02);

  const data = c.getImageData(0, 0, width, height).data;
  const step = Math.max(2, Math.round(height / 90));
  const points: { x: number; y: number }[] = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] > 130) points.push({ x, y });
    }
  }
  return points;
}

function build() {
  const el = canvas.value;
  if (!el) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(props.size * dpr);
  const h = Math.round(props.size * dpr);
  el.width = w;
  el.height = h;

  const targets = rasterise(w, h);
  const baseHue = hueOf(props.color);
  dots = targets.map((p, i) => {
    const a = (i / targets.length) * TAU * 3.7 + Math.random() * TAU;
    const r = h * (0.75 + Math.random() * 0.9);
    return {
      x: w / 2 + Math.cos(a) * r,
      y: h / 2 + Math.sin(a) * r,
      sx: w / 2 + Math.cos(a) * r,
      sy: h / 2 + Math.sin(a) * r,
      tx: p.x,
      ty: p.y,
      delay: Math.random() * 380,
      hue: baseHue + (Math.random() - 0.5) * 34,
    };
  });
  start = performance.now();
}

function hueOf(css: string): number {
  // Accepts #rrggbb; falls back to gold.
  if (!css.startsWith('#')) return 46;
  const n = parseInt(css.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 46;
  const d = max - min;
  let hue: number;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  return ((hue * 60) + 360) % 360;
}

const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

function loop() {
  raf = requestAnimationFrame(loop);
  const el = canvas.value;
  if (!el) return;
  const ctx = el.getContext('2d');
  if (!ctx) return;

  const elapsed = performance.now() - start;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, el.width, el.height);
  ctx.globalCompositeOperation = 'lighter';

  let landed = 0;
  for (const d of dots) {
    const p = clamp((elapsed - d.delay) / ASSEMBLE_MS, 0, 1);
    const e = p >= 1 ? 1 : easeOutBack(p);
    d.x = d.sx + (d.tx - d.sx) * e;
    d.y = d.sy + (d.ty - d.sy) * e;
    if (p >= 1) landed++;

    const size = (1 - p) * 3.2 * dpr + 1.3 * dpr;
    const alpha = 0.35 + p * 0.6;
    ctx.fillStyle = `hsla(${d.hue}, 100%, ${68 + p * 18}%, ${alpha})`;
    ctx.beginPath();
    ctx.arc(d.x, d.y, size, 0, TAU);
    ctx.fill();
  }

  // Crisp glyph fades in once assembly is essentially complete.
  const settle = clamp((elapsed - ASSEMBLE_MS - HOLD_MS) / 420, 0, 1);
  if (settle > 0) {
    ctx.globalCompositeOperation = 'source-over';
    const fontSize = Math.round(el.height * 0.86);
    ctx.font = `900 ${fontSize}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = props.color;
    ctx.shadowBlur = 40 * dpr * settle;
    ctx.fillStyle = props.color;
    ctx.globalAlpha = settle;
    ctx.fillText(props.rank, el.width / 2, el.height / 2 + fontSize * 0.02);
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }
  void landed;
}

onMounted(() => {
  build();
  raf = requestAnimationFrame(loop);
});
watch(() => [props.rank, props.size], build);
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <canvas
    ref="canvas"
    class="rank"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :aria-label="`评级 ${rank}`"
  />
</template>

<style scoped>
.rank {
  display: block;
}
</style>
