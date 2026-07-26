<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';

/**
 * Deterministic per-chart artwork.
 *
 * A song list with no cover art always looks like a spreadsheet. Rather than ship
 * image assets, every chart gets artwork derived from a hash of its id: the hash
 * picks the palette, the composition style and all the shape parameters, so a given
 * chart always renders the exact same art on every machine.
 */
const props = withDefaults(defineProps<{ seed: string; size?: number; label?: string }>(), { size: 128 });

const canvas = ref<HTMLCanvasElement | null>(null);

/** FNV-1a — small, fast, and good enough spread for art parameters. */
function hash(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function draw() {
  const el = canvas.value;
  if (!el) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const s = props.size;
  el.width = Math.round(s * dpr);
  el.height = Math.round(s * dpr);
  const ctx = el.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, s, s);

  const h = hash(props.seed);
  const rand = mulberry32(h);
  const hueA = h % 360;
  const hueB = (hueA + 55 + Math.floor(rand() * 130)) % 360;
  const style = h % 4;

  // Base wash
  const g = ctx.createLinearGradient(0, 0, s, s);
  g.addColorStop(0, `hsl(${hueA}, 68%, 22%)`);
  g.addColorStop(0.55, `hsl(${(hueA + hueB) / 2}, 60%, 13%)`);
  g.addColorStop(1, `hsl(${hueB}, 72%, 17%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  if (style === 0) {
    // Layered sine ribbons
    for (let i = 0; i < 6; i++) {
      const amp = s * (0.05 + rand() * 0.14);
      const yBase = s * (0.2 + i * 0.13);
      const freq = 1.4 + rand() * 2.6;
      const phase = rand() * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, yBase);
      for (let x = 0; x <= s; x += 3) {
        ctx.lineTo(x, yBase + Math.sin((x / s) * Math.PI * freq + phase) * amp);
      }
      ctx.lineTo(s, s);
      ctx.lineTo(0, s);
      ctx.closePath();
      ctx.fillStyle = `hsla(${hueA + i * 14}, 88%, 60%, ${0.09 + i * 0.015})`;
      ctx.fill();
    }
  } else if (style === 1) {
    // Concentric arcs
    const cx = s * (0.32 + rand() * 0.36);
    const cy = s * (0.32 + rand() * 0.36);
    for (let i = 0; i < 9; i++) {
      const r = s * (0.08 + i * 0.075);
      const start = rand() * Math.PI * 2;
      const sweep = 0.7 + rand() * 4.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, start + sweep);
      ctx.strokeStyle = `hsla(${hueB - i * 9}, 92%, ${58 + i * 2}%, ${0.5 - i * 0.04})`;
      ctx.lineWidth = s * (0.012 + rand() * 0.026);
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  } else if (style === 2) {
    // Overlapping prisms
    for (let i = 0; i < 7; i++) {
      const cx = s * rand();
      const cy = s * rand();
      const r = s * (0.16 + rand() * 0.34);
      const rot = rand() * Math.PI * 2;
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = rot + (k / 3) * Math.PI * 2;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = `hsla(${hueA + i * 22}, 90%, 58%, 0.13)`;
      ctx.fill();
      ctx.strokeStyle = `hsla(${hueB + i * 12}, 95%, 72%, 0.28)`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  } else {
    // Radial spectrum bars
    const cx = s * 0.5;
    const cy = s * 0.56;
    const n = 46;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const inner = s * 0.13;
      const len = s * (0.06 + Math.pow(rand(), 1.7) * 0.3);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * (inner + len), cy + Math.sin(a) * (inner + len));
      ctx.strokeStyle = `hsla(${hueA + i * 3}, 92%, 62%, 0.55)`;
      ctx.lineWidth = s * 0.016;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }

  // Corner light
  const glow = ctx.createRadialGradient(s * 0.24, s * 0.2, 0, s * 0.24, s * 0.2, s * 0.85);
  glow.addColorStop(0, `hsla(${hueB}, 100%, 72%, 0.34)`);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, s, s);
  ctx.restore();

  // Scanlines + edge darkening keep it from reading as clip-art
  ctx.globalAlpha = 0.055;
  ctx.fillStyle = '#000';
  for (let y = 0; y < s; y += 3) ctx.fillRect(0, y, s, 1);
  ctx.globalAlpha = 1;

  const vig = ctx.createRadialGradient(s / 2, s / 2, s * 0.25, s / 2, s / 2, s * 0.78);
  vig.addColorStop(0, 'transparent');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, s, s);
}

onMounted(draw);
watch(() => [props.seed, props.size], draw);
</script>

<template>
  <div class="cover" :style="{ width: `${size}px`, height: `${size}px` }">
    <canvas ref="canvas" :style="{ width: `${size}px`, height: `${size}px` }" />
    <span v-if="label" class="tag">{{ label }}</span>
  </div>
</template>

<style scoped>
.cover {
  position: relative;
  border-radius: var(--r-md);
  overflow: hidden;
  flex: none;
  box-shadow: var(--e2);
  isolation: isolate;
}
.cover::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  border: 1px solid rgba(255, 255, 255, 0.14);
  pointer-events: none;
}
canvas {
  display: block;
}
.tag {
  position: absolute;
  left: 7px;
  bottom: 7px;
  padding: 2px 7px;
  border-radius: var(--r-pill);
  background: rgba(3, 5, 14, 0.72);
  backdrop-filter: blur(6px);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.09em;
  color: #cfe4ff;
}
</style>
