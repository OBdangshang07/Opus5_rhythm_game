import { TAU } from '../types';

export const enum PKind {
  Spark = 0,
  Shard = 1,
  Glow = 2,
  Crumble = 3,
  Ring = 4,
  Stream = 5,
  Ray = 6,
  Ember = 7,
}

const CAP = 4600;

/**
 * Structure-of-arrays particle pool.
 *
 * All state lives in flat Float32Arrays and dead particles are swapped with the last live
 * one, so a full screen of effects allocates nothing and never triggers GC mid-song —
 * a single collection pause is enough to cost the player a note.
 */
export class ParticleSystem {
  private readonly x = new Float32Array(CAP);
  private readonly y = new Float32Array(CAP);
  private readonly vx = new Float32Array(CAP);
  private readonly vy = new Float32Array(CAP);
  private readonly life = new Float32Array(CAP);
  private readonly maxLife = new Float32Array(CAP);
  private readonly size = new Float32Array(CAP);
  private readonly rot = new Float32Array(CAP);
  private readonly vrot = new Float32Array(CAP);
  private readonly hue = new Float32Array(CAP);
  private readonly sat = new Float32Array(CAP);
  private readonly lum = new Float32Array(CAP);
  private readonly drag = new Float32Array(CAP);
  private readonly grav = new Float32Array(CAP);
  private readonly kind = new Uint8Array(CAP);
  private count = 0;

  /** global density multiplier (settings + combo milestones) */
  density = 1;

  get alive(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  private spawn(
    kind: PKind,
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
    hue: number,
    sat = 90,
    lum = 62,
    grav = 0,
    drag = 0.92,
    vrot = 0,
  ): void {
    if (this.count >= CAP) return;
    const i = this.count++;
    this.kind[i] = kind;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size[i] = size;
    this.rot[i] = Math.random() * TAU;
    this.vrot[i] = vrot;
    this.hue[i] = hue;
    this.sat[i] = sat;
    this.lum[i] = lum;
    this.grav[i] = grav;
    this.drag[i] = drag;
  }

  /* --------------------------------- emitters -------------------------------- */

  /** PERFECT — golden burst plus an expanding shock ring. */
  perfect(x: number, y: number, laneWidth: number): void {
    const n = Math.round(22 * this.density);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + Math.random() * 0.3;
      const speed = 130 + Math.random() * 340;
      this.spawn(
        PKind.Spark,
        x,
        y,
        Math.cos(a) * speed,
        Math.sin(a) * speed * 0.72 - 60,
        0.34 + Math.random() * 0.3,
        1.6 + Math.random() * 2.6,
        44 + Math.random() * 16,
        100,
        68,
        420,
        0.9,
      );
    }
    for (let i = 0; i < Math.round(6 * this.density); i++) {
      this.spawn(
        PKind.Ember,
        x + (Math.random() - 0.5) * laneWidth,
        y,
        (Math.random() - 0.5) * 40,
        -160 - Math.random() * 200,
        0.7 + Math.random() * 0.5,
        1.2 + Math.random() * 1.8,
        48,
        100,
        72,
        -30,
        0.97,
      );
    }
    this.spawn(PKind.Ring, x, y, 0, 0, 0.42, laneWidth * 0.34, 46, 100, 70);
    this.spawn(PKind.Ring, x, y, 0, 0, 0.62, laneWidth * 0.2, 40, 100, 62);
  }

  /** GREAT — cool blue shards flung outward. */
  great(x: number, y: number, laneWidth: number): void {
    const n = Math.round(14 * this.density);
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6;
      const speed = 110 + Math.random() * 250;
      this.spawn(
        PKind.Shard,
        x + (Math.random() - 0.5) * laneWidth * 0.5,
        y,
        Math.cos(a) * speed,
        Math.sin(a) * speed,
        0.3 + Math.random() * 0.26,
        2.4 + Math.random() * 3.4,
        195 + Math.random() * 22,
        95,
        64,
        520,
        0.9,
        (Math.random() - 0.5) * 22,
      );
    }
    this.spawn(PKind.Ring, x, y, 0, 0, 0.3, laneWidth * 0.22, 198, 95, 66);
  }

  /** GOOD — soft white motes drifting up and out. */
  good(x: number, y: number, laneWidth: number): void {
    const n = Math.round(9 * this.density);
    for (let i = 0; i < n; i++) {
      this.spawn(
        PKind.Glow,
        x + (Math.random() - 0.5) * laneWidth * 0.7,
        y + (Math.random() - 0.5) * 8,
        (Math.random() - 0.5) * 90,
        -50 - Math.random() * 110,
        0.34 + Math.random() * 0.24,
        3 + Math.random() * 4,
        210,
        16,
        92,
        60,
        0.94,
      );
    }
  }

  /** MISS — grey debris that crumbles downward. */
  miss(x: number, y: number, laneWidth: number): void {
    const n = Math.round(11 * this.density);
    for (let i = 0; i < n; i++) {
      this.spawn(
        PKind.Crumble,
        x + (Math.random() - 0.5) * laneWidth * 0.9,
        y + (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 110,
        -20 + Math.random() * 40,
        0.6 + Math.random() * 0.45,
        2.6 + Math.random() * 4.2,
        230,
        8,
        48,
        900,
        0.985,
        (Math.random() - 0.5) * 14,
      );
    }
  }

  /** Continuous jet while a hold is being pressed. */
  holdStream(x: number, y: number, laneWidth: number, hue: number, dt: number): void {
    const n = Math.random() < dt * 70 * this.density ? 1 + Math.round(Math.random() * 2) : 0;
    for (let i = 0; i < n; i++) {
      this.spawn(
        PKind.Stream,
        x + (Math.random() - 0.5) * laneWidth * 0.72,
        y + (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 70,
        -190 - Math.random() * 240,
        0.3 + Math.random() * 0.28,
        1.6 + Math.random() * 2.4,
        hue,
        94,
        66,
        -40,
        0.95,
      );
    }
  }

  /** Radial light rays for the 300-combo detonation. */
  rayBurst(x: number, y: number, count = 26, hueBase = 46): void {
    const n = Math.round(count * Math.min(1.6, this.density));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + Math.random() * 0.12;
      this.spawn(
        PKind.Ray,
        x,
        y,
        Math.cos(a) * 900,
        Math.sin(a) * 900,
        0.5 + Math.random() * 0.35,
        3 + Math.random() * 5,
        hueBase + Math.random() * 40,
        100,
        70,
        0,
        0.985,
      );
    }
  }

  /** Celebration fountain used on the results screen. */
  firework(x: number, y: number, hue: number): void {
    const n = Math.round(48 * this.density);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + Math.random() * 0.2;
      const speed = 180 + Math.random() * 420;
      this.spawn(
        PKind.Spark,
        x,
        y,
        Math.cos(a) * speed,
        Math.sin(a) * speed,
        0.9 + Math.random() * 0.8,
        1.8 + Math.random() * 3,
        hue + Math.random() * 50,
        100,
        66,
        260,
        0.955,
      );
    }
    this.spawn(PKind.Ring, x, y, 0, 0, 0.7, 26, hue, 100, 70);
  }

  /* ---------------------------------- update --------------------------------- */

  update(dt: number): void {
    for (let i = 0; i < this.count; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.count;
        if (i !== last) this.swap(i, last);
        i--;
        continue;
      }
      const d = Math.pow(this.drag[i], dt * 60);
      this.vx[i] *= d;
      this.vy[i] *= d;
      this.vy[i] += this.grav[i] * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      this.rot[i] += this.vrot[i] * dt;
    }
  }

  private swap(a: number, b: number): void {
    const arrays = [
      this.x, this.y, this.vx, this.vy, this.life, this.maxLife,
      this.size, this.rot, this.vrot, this.hue, this.sat, this.lum, this.drag, this.grav,
    ];
    for (const arr of arrays) {
      const t = arr[a];
      arr[a] = arr[b];
      arr[b] = t;
    }
    const k = this.kind[a];
    this.kind[a] = this.kind[b];
    this.kind[b] = k;
  }

  /* ----------------------------------- draw ---------------------------------- */

  draw(ctx: CanvasRenderingContext2D): void {
    if (!this.count) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.count; i++) {
      const t = this.life[i] / this.maxLife[i];
      const alpha = t * t;
      const h = this.hue[i];
      const s = this.sat[i];
      const l = this.lum[i];
      const x = this.x[i];
      const y = this.y[i];
      const size = this.size[i];

      switch (this.kind[i]) {
        case PKind.Spark:
        case PKind.Stream:
        case PKind.Ember: {
          // Streak in the direction of travel: reads as speed rather than dots.
          const len = Math.min(34, Math.hypot(this.vx[i], this.vy[i]) * 0.028);
          const nx = this.vx[i];
          const ny = this.vy[i];
          const nl = Math.hypot(nx, ny) || 1;
          ctx.strokeStyle = `hsla(${h},${s}%,${l}%,${alpha})`;
          ctx.lineWidth = size * (0.5 + t * 0.8);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - (nx / nl) * len, y - (ny / nl) * len);
          ctx.stroke();
          break;
        }
        case PKind.Shard: {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(this.rot[i]);
          ctx.fillStyle = `hsla(${h},${s}%,${l}%,${alpha})`;
          ctx.beginPath();
          ctx.moveTo(0, -size);
          ctx.lineTo(size * 0.62, size * 0.75);
          ctx.lineTo(-size * 0.62, size * 0.75);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          break;
        }
        case PKind.Glow: {
          const r = size * (1.6 - t * 0.5);
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, `hsla(${h},${s}%,${l}%,${alpha * 0.95})`);
          g.addColorStop(1, `hsla(${h},${s}%,${l}%,0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
          break;
        }
        case PKind.Crumble: {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(this.rot[i]);
          ctx.fillStyle = `hsla(${h},${s}%,${l}%,${alpha * 0.85})`;
          ctx.fillRect(-size * 0.5, -size * 0.5, size, size * 0.7);
          ctx.restore();
          break;
        }
        case PKind.Ring: {
          const p = 1 - t;
          const r = size + p * size * 7.5;
          ctx.strokeStyle = `hsla(${h},${s}%,${l}%,${alpha * 0.85})`;
          ctx.lineWidth = Math.max(0.6, 5 * t);
          ctx.beginPath();
          ctx.ellipse(x, y, r, r * 0.42, 0, 0, TAU);
          ctx.stroke();
          break;
        }
        case PKind.Ray: {
          const nx = this.vx[i];
          const ny = this.vy[i];
          const nl = Math.hypot(nx, ny) || 1;
          const p = 1 - t;
          const inner = 20 + p * 240;
          const outer = inner + 120 + p * 260;
          const grad = ctx.createLinearGradient(
            x + (nx / nl) * inner,
            y + (ny / nl) * inner,
            x + (nx / nl) * outer,
            y + (ny / nl) * outer,
          );
          grad.addColorStop(0, `hsla(${h},${s}%,${l}%,${alpha * 0.85})`);
          grad.addColorStop(1, `hsla(${h},${s}%,${l}%,0)`);
          ctx.strokeStyle = grad;
          ctx.lineWidth = this.size[i] * t;
          ctx.beginPath();
          ctx.moveTo(x + (nx / nl) * inner, y + (ny / nl) * inner);
          ctx.lineTo(x + (nx / nl) * outer, y + (ny / nl) * outer);
          ctx.stroke();
          break;
        }
      }
    }
    ctx.restore();
  }
}
