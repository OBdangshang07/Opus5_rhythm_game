<script setup lang="ts">
/**
 * App-wide ambient backdrop.
 *
 * Deliberately CSS-only: four large blurred colour fields drifting on long
 * keyframes, a perspective dot grid, and a static SVG grain overlay. No canvas,
 * no requestAnimationFrame — so it costs nothing on battery and never competes
 * with the gameplay renderer for frame budget.
 */
withDefaults(defineProps<{ intensity?: number }>(), { intensity: 1 });
</script>

<template>
  <div class="backdrop" aria-hidden="true" :style="{ '--k': intensity }">
    <div class="orb o1" />
    <div class="orb o2" />
    <div class="orb o3" />
    <div class="orb o4" />
    <div class="grid" />
    <div class="vignette" />
    <div class="grain" />
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  background:
    radial-gradient(120% 80% at 50% -10%, #0a1030 0%, transparent 60%),
    linear-gradient(180deg, #05070f 0%, #03040b 55%, #05060e 100%);
}

.orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(90px);
  opacity: calc(0.5 * var(--k));
  will-change: transform;
}
.o1 {
  width: 46vw;
  height: 46vw;
  left: -10vw;
  top: -12vw;
  background: radial-gradient(circle, rgba(69, 224, 255, 0.5), transparent 68%);
  animation: drift1 34s var(--ease-in-out) infinite;
}
.o2 {
  width: 40vw;
  height: 40vw;
  right: -8vw;
  top: -6vw;
  background: radial-gradient(circle, rgba(255, 90, 210, 0.4), transparent 68%);
  animation: drift2 41s var(--ease-in-out) infinite;
}
.o3 {
  width: 52vw;
  height: 52vw;
  left: 18vw;
  bottom: -30vw;
  background: radial-gradient(circle, rgba(157, 123, 255, 0.4), transparent 70%);
  animation: drift3 47s var(--ease-in-out) infinite;
}
.o4 {
  width: 28vw;
  height: 28vw;
  right: 16vw;
  bottom: -6vw;
  background: radial-gradient(circle, rgba(94, 242, 176, 0.22), transparent 70%);
  animation: drift4 38s var(--ease-in-out) infinite;
}

@keyframes drift1 {
  0%, 100% { transform: translate3d(0, 0, 0) scale(1); }
  50% { transform: translate3d(6vw, 8vh, 0) scale(1.14); }
}
@keyframes drift2 {
  0%, 100% { transform: translate3d(0, 0, 0) scale(1.06); }
  50% { transform: translate3d(-7vw, 10vh, 0) scale(0.92); }
}
@keyframes drift3 {
  0%, 100% { transform: translate3d(0, 0, 0) scale(1); }
  50% { transform: translate3d(-9vw, -7vh, 0) scale(1.1); }
}
@keyframes drift4 {
  0%, 100% { transform: translate3d(0, 0, 0) scale(0.95); }
  50% { transform: translate3d(5vw, -9vh, 0) scale(1.2); }
}

/* Perspective dot field — fades out toward the top so content stays readable. */
.grid {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(circle at center, rgba(150, 185, 255, 0.16) 1px, transparent 1px);
  background-size: 34px 34px;
  mask-image: linear-gradient(180deg, transparent 0%, #000 45%, #000 82%, transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 45%, #000 82%, transparent 100%);
  opacity: calc(0.55 * var(--k));
}

.vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(115% 85% at 50% 38%, transparent 42%, rgba(0, 0, 0, 0.62) 100%);
}

/* Static film grain, inlined as SVG so there is no asset to fetch. */
.grain {
  position: absolute;
  inset: -50%;
  opacity: 0.032;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23n)'/%3E%3C/svg%3E");
}
</style>
