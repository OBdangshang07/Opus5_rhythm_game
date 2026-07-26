import type { Spectrum } from '../audio/AudioEngine';
import { clamp, TAU } from '../types';

interface Star {
  x: number;
  y: number;
  z: number;
  r: number;
  tw: number;
  hue: number;
}

/**
 * Multi-layer parallax background.
 *
 * Four depth planes (far starfield -> near starfield -> perspective grid -> spectrum ring)
 * all react to the live FFT: the low band drives scale/zoom pulses, the high band drives
 * twinkle and grid brightness. Combo shifts the global hue so the whole screen visibly
 * escalates as a run goes on.
 */
export class BackgroundLayer {
  private stars: Star[] = [];
  private width = 0;
  private height = 0;
  private t = 0;
  private zoom = 1;
  private lowSmooth = 0;
  private highSmooth = 0;
  private beatFlash = 0;

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    const count = Math.round(clamp((width * height) / 5200, 90, 460));
    this.stars = Array.from({ length: count }, () => {
      const z = Math.random();
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        z,
        r: 0.4 + (1 - z) * 2.1,
        tw: Math.random() * TAU,
        hue: 190 + Math.random() * 150,
      };
    });
  }

  /** Called on every beat boundary so the grid gets a discrete kick. */
  pulse(strength = 1): void {
    this.beatFlash = Math.min(1.4, this.beatFlash + strength);
  }

  update(dt: number, spectrum: Spectrum | null): void {
    this.t += dt;
    const low = spectrum?.low ?? 0;
    const high = spectrum?.high ?? 0;
    // Asymmetric smoothing: snap up on transients, fall off slowly.
    this.lowSmooth += (low - this.lowSmooth) * (low > this.lowSmooth ? 0.45 : 0.08);
    this.highSmooth += (high - this.highSmooth) * (high > this.highSmooth ? 0.55 : 0.12);
    this.zoom += (1 + this.lowSmooth * 0.11 - this.zoom) * 0.14;
    this.beatFlash *= Math.pow(0.0025, dt);

    const drift = dt * (28 + this.lowSmooth * 90);
    for (const s of this.stars) {
      s.y += drift * (0.22 + (1 - s.z) * 1.5);
      s.x += Math.sin(this.t * 0.22 + s.tw) * dt * 6 * (1 - s.z);
      if (s.y > this.height + 8) {
        s.y = -8;
        s.x = Math.random() * this.width;
      }
      if (s.x < -8) s.x = this.width + 8;
      else if (s.x > this.width + 8) s.x = -8;
    }
  }

  draw(ctx: CanvasRenderingContext2D, opts: { hueShift: number; intensity: number }): void {
    const { width: w, height: h } = this;
    const hue = opts.hueShift;
    const cx = w / 2;
    const cy = h * 0.42;

    /* ---------------------------- layer 0: deep gradient ---------------------------- */
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.95);
    bg.addColorStop(0, `hsl(${233 + hue}, 46%, ${8 + this.lowSmooth * 5}%)`);
    bg.addColorStop(0.45, `hsl(${242 + hue}, 52%, ${5 + this.lowSmooth * 3}%)`);
    bg.addColorStop(1, `hsl(${252 + hue}, 60%, 2.5%)`);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    /* ------------------------- layer 1: far / near starfield ------------------------ */
    for (const s of this.stars) {
      const parallax = 0.35 + (1 - s.z) * 0.9;
      const sx = cx + (s.x - cx) * (1 + (this.zoom - 1) * parallax);
      const sy = cy + (s.y - cy) * (1 + (this.zoom - 1) * parallax);
      const twinkle = 0.45 + 0.55 * Math.sin(this.t * (2.2 + s.z * 5) + s.tw);
      const a = clamp((0.16 + (1 - s.z) * 0.5) * (0.55 + twinkle * (0.4 + this.highSmooth * 1.5)), 0, 1);
      const r = s.r * (1 + this.highSmooth * 0.7);
      ctx.fillStyle = `hsla(${s.hue + hue}, 88%, ${72 + this.highSmooth * 18}%, ${a})`;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, TAU);
      ctx.fill();
    }

    /* --------------------------- layer 2: perspective grid ------------------------- */
    const horizon = h * 0.3;
    const gridAlpha = 0.05 + this.highSmooth * 0.16 + this.beatFlash * 0.1;
    ctx.strokeStyle = `hsla(${196 + hue}, 92%, 62%, ${gridAlpha})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const vanishX = cx;
    for (let i = -14; i <= 14; i++) {
      const spread = i * (w / 13) * this.zoom;
      ctx.moveTo(vanishX, horizon);
      ctx.lineTo(cx + spread, h);
    }
    // Horizontal rungs marching toward the viewer, tied to the beat clock.
    const scroll = (this.t * 0.42) % 1;
    for (let i = 0; i < 16; i++) {
      const p = (i + scroll) / 16;
      const eased = p * p * p;
      const y = horizon + eased * (h - horizon);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Horizon glow
    const hg = ctx.createLinearGradient(0, horizon - 90, 0, horizon + 130);
    hg.addColorStop(0, `hsla(${280 + hue}, 90%, 60%, 0)`);
    hg.addColorStop(0.45, `hsla(${272 + hue}, 95%, 62%, ${0.1 + this.lowSmooth * 0.24})`);
    hg.addColorStop(1, `hsla(${196 + hue}, 95%, 58%, 0)`);
    ctx.fillStyle = hg;
    ctx.fillRect(0, horizon - 90, w, 220);

    /* -------------------------- layer 3: radial spectrum ring ---------------------- */
    if (opts.intensity > 0.01) {
      const bins = this.spectrumBins;
      if (bins) {
        const radius = Math.min(w, h) * 0.2 * this.zoom;
        const n = 84;
        ctx.lineWidth = Math.max(1.4, (TAU * radius) / n / 2.6);
        for (let i = 0; i < n; i++) {
          // Log-ish bin mapping keeps bass from hogging the ring.
          const idx = Math.floor(Math.pow(i / n, 1.7) * (bins.length * 0.62));
          const v = (bins[idx] ?? 0) / 255;
          const a = -Math.PI / 2 + (i / n) * TAU;
          const r0 = radius;
          const r1 = radius + v * radius * 1.15;
          ctx.strokeStyle = `hsla(${190 + hue + i * 1.6}, 95%, ${52 + v * 30}%, ${(0.1 + v * 0.6) * opts.intensity})`;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.92);
          ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * 0.92);
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  private spectrumBins: Uint8Array | null = null;

  setSpectrum(spectrum: Spectrum | null): void {
    this.spectrumBins = spectrum?.bins ?? null;
  }

  get lowEnergy(): number {
    return this.lowSmooth;
  }

  get highEnergy(): number {
    return this.highSmooth;
  }
}
