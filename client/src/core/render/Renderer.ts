import type { Spectrum } from '../audio/AudioEngine';
import type { GameEngine } from '../game/GameEngine';
import { clamp, lerp } from '../types';
import { BackgroundLayer } from './BackgroundLayer';
import { computeLayout, laneAt, laneCenter, laneHue, type Layout } from './Layout';
import { ParticleSystem } from './ParticleSystem';
import { PlayfieldLayer, type ErrorTick, type JudgementPopup, type LineBurst, type VisualState } from './PlayfieldLayer';
import { PostProcess } from './PostProcess';

export interface RendererOptions {
  bloom: boolean;
  chromatic: boolean;
  /** particle density multiplier (0 disables) */
  particles: number;
  shake: boolean;
  /** 0 = flat scroller, 1 = full 2.5D runway */
  perspective: number;
  /** device-pixel-ratio cap; lower = faster */
  maxDpr?: number;
}

const DEFAULTS: RendererOptions = {
  bloom: true,
  chromatic: true,
  particles: 1,
  shake: true,
  perspective: 0.62,
  maxDpr: 1.5,
};

/**
 * Owns the whole visual pipeline.
 *
 *   background (2D) ─┐
 *   playfield  (2D) ─┼─> offscreen "scene" canvas ─> WebGL bloom + chromatic ─> screen
 *   particles  (2D) ─┘
 *
 * All the combo-reactive direction lives here: bloom and chromatic strength ramp with the
 * combo, milestones fire one-shot flashes / rays / shake, and the whole frame is translated
 * by the shake offset.
 */
export class Renderer {
  readonly scene: HTMLCanvasElement;
  readonly output: HTMLCanvasElement;
  layout: Layout;

  private readonly sceneCtx: CanvasRenderingContext2D;
  private readonly fallbackCtx: CanvasRenderingContext2D | null = null;
  private readonly post: PostProcess;
  private readonly background = new BackgroundLayer();
  private readonly playfield = new PlayfieldLayer();
  readonly particles = new ParticleSystem();

  private opts: RendererOptions;
  private dpr = 1;
  private lastFrame = 0;
  private t = 0;

  /* ------------------------------ effect state ------------------------------ */
  private hueShift = 0;
  private flash = 0;
  private shakeX = 0;
  private shakeY = 0;
  private shakeAmp = 0;
  private comboScale = 1;
  private displayScore = 0;
  private linePulse = 0;
  private lastBeat = -1;
  private bursts: LineBurst[] = [];
  private ticks: ErrorTick[] = [];
  private popup: JudgementPopup | null = null;
  private spectrum: Spectrum | null = null;

  constructor(
    private readonly container: HTMLElement,
    keyMode: 4 | 6 | 8,
    opts: Partial<RendererOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };

    this.scene = document.createElement('canvas');
    const sctx = this.scene.getContext('2d', { alpha: false });
    if (!sctx) throw new Error('Canvas2D is not available');
    this.sceneCtx = sctx;

    this.output = document.createElement('canvas');
    this.output.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(this.output);

    this.post = new PostProcess(this.output);
    if (!this.post.ok) {
      // No WebGL: draw the scene straight to the visible canvas, minus post effects.
      this.fallbackCtx = this.output.getContext('2d', { alpha: false });
    }

    this.layout = computeLayout(1280, 720, keyMode, this.opts.perspective);
    this.resize(keyMode);
  }

  setOptions(opts: Partial<RendererOptions>): void {
    this.opts = { ...this.opts, ...opts };
  }

  resize(keyMode: 4 | 6 | 8): void {
    const rect = this.container.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || this.container.clientWidth || 1280));
    const cssH = Math.max(240, Math.round(rect.height || this.container.clientHeight || 720));
    this.dpr = Math.min(window.devicePixelRatio || 1, this.opts.maxDpr ?? 1.5);
    const w = Math.round(cssW * this.dpr);
    const h = Math.round(cssH * this.dpr);

    if (this.scene.width !== w || this.scene.height !== h) {
      this.scene.width = w;
      this.scene.height = h;
    }
    if (this.post.ok) this.post.resize(w, h);
    else {
      this.output.width = w;
      this.output.height = h;
    }
    this.layout = computeLayout(w, h, keyMode, this.opts.perspective);
    this.background.resize(w, h);
  }

  /** Map a client-space x coordinate to a lane (touch input). */
  laneAtClientX(clientX: number): number {
    const rect = this.output.getBoundingClientRect();
    return laneAt(this.layout, (clientX - rect.left) * this.dpr);
  }

  /* --------------------------------- the frame -------------------------------- */

  frame(engine: GameEngine, spectrum: Spectrum | null): void {
    const now = performance.now();
    const dt = this.lastFrame ? clamp((now - this.lastFrame) / 1000, 0, 0.05) : 0.016;
    this.lastFrame = now;
    this.t += dt;

    this.spectrum = spectrum;
    this.background.setSpectrum(spectrum);
    this.background.update(dt, spectrum);

    this.consumeEngineEvents(engine, dt);
    this.advanceEffects(engine, dt);

    const l = this.layout;
    const ctx = this.sceneCtx;
    const combo = engine.scoring.combo;
    const intensity = clamp(combo / 400, 0, 1);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#03040c';
    ctx.fillRect(0, 0, l.width, l.height);
    ctx.translate(this.shakeX, this.shakeY);

    this.background.draw(ctx, { hueShift: this.hueShift, intensity: 0.4 + intensity * 0.6 });

    const vs: VisualState = {
      hueShift: this.hueShift,
      intensity,
      edgeGlow: combo >= 50 ? 0.3 + clamp((combo - 50) / 500, 0, 0.55) : 0,
      linePulse: this.linePulse,
      bursts: this.bursts,
      popup: this.popup,
      ticks: this.ticks,
      comboScale: this.comboScale,
      displayScore: this.displayScore,
      hidden: engine.mods.includes('HD'),
      ghost: engine.isReplay,
      lowEnergy: this.background.lowEnergy,
      highEnergy: this.background.highEnergy,
      t: this.t,
    };

    this.playfield.draw(ctx, engine, l, vs);
    this.particles.draw(ctx);
    this.drawEdgeGlow(ctx, l, vs.edgeGlow);

    ctx.setTransform(1, 0, 0, 1, 0, 0);

    /* ------------------------------ present ------------------------------ */
    if (this.post.ok) {
      const bloomBase = this.opts.bloom ? 0.55 : 0.0;
      const chromaBase = this.opts.chromatic ? 0.0016 : 0;
      this.post.render(this.scene, {
        bloom: bloomBase * (1 + intensity * 0.9) + this.flash * 0.5,
        chroma: chromaBase * (1 + intensity * 3.4) + this.flash * 0.004,
        flash: this.flash * 0.85,
        vignette: 0.34,
        grain: 0.014,
        time: this.t,
        threshold: 0.62 - intensity * 0.14,
      });
    } else if (this.fallbackCtx) {
      this.fallbackCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.fallbackCtx.drawImage(this.scene, 0, 0);
      if (this.flash > 0.01) {
        this.fallbackCtx.fillStyle = `rgba(255,255,255,${this.flash * 0.8})`;
        this.fallbackCtx.fillRect(0, 0, l.width, l.height);
      }
    }
  }

  /* ---------------------------- reacting to the game --------------------------- */

  private consumeEngineEvents(engine: GameEngine, dt: number): void {
    const l = this.layout;
    this.particles.density = this.opts.particles * (engine.scoring.combo >= 100 ? 2 : 1);

    for (const fb of engine.drainFeedback()) {
      const x = laneCenter(l, clamp(fb.lane, 0, l.keyMode - 1));
      const y = l.judgeY;

      if (this.opts.particles > 0) {
        switch (fb.judgement) {
          case 'perfect':
            this.particles.perfect(x, y, l.laneWidth);
            break;
          case 'great':
            this.particles.great(x, y, l.laneWidth);
            break;
          case 'good':
            this.particles.good(x, y, l.laneWidth);
            break;
          case 'bad':
            this.particles.good(x, y, l.laneWidth);
            this.particles.miss(x, y, l.laneWidth);
            break;
          case 'miss':
            this.particles.miss(x, y, l.laneWidth);
            break;
        }
      }

      this.bursts.push({ lane: fb.lane, life: 1, judgement: fb.judgement });
      this.popup = { judgement: fb.judgement, life: 1, error: fb.error };
      if (fb.error !== null) this.ticks.push({ error: fb.error, life: 1, judgement: fb.judgement });
      if (fb.judgement !== 'miss') {
        this.comboScale = 1.34;
        this.linePulse = Math.min(1.4, this.linePulse + 0.55);
      } else if (this.opts.shake) {
        this.shakeAmp = Math.max(this.shakeAmp, 3.5);
      }
    }

    for (const m of engine.drainMilestones()) this.milestone(m, engine);

    // Continuous hold effects.
    if (this.opts.particles > 0 && engine.state === 'running') {
      for (let lane = 0; lane < l.keyMode; lane++) {
        if (!engine.isHoldingLane(lane)) continue;
        this.particles.holdStream(
          laneCenter(l, lane),
          l.judgeY,
          l.laneWidth,
          laneHue(lane, l.keyMode) + this.hueShift,
          dt,
        );
      }
    }

    this.particles.update(dt);
  }

  private milestone(combo: number, engine: GameEngine): void {
    const l = this.layout;
    const cx = l.width / 2;
    if (combo >= 300) {
      this.flash = 1;
      if (this.opts.particles > 0) this.particles.rayBurst(cx, l.judgeY, 34, 44);
      if (this.opts.shake) this.shakeAmp = 14;
    } else if (combo >= 100) {
      this.flash = Math.max(this.flash, 0.28);
      if (this.opts.particles > 0) this.particles.rayBurst(cx, l.judgeY, 16, 196);
      if (this.opts.shake) this.shakeAmp = Math.max(this.shakeAmp, 4);
    } else if (combo >= 50) {
      this.flash = Math.max(this.flash, 0.14);
      if (this.opts.particles > 0) this.particles.rayBurst(cx, l.judgeY, 10, 300);
    }
    void engine;
  }

  private advanceEffects(engine: GameEngine, dt: number): void {
    const combo = engine.scoring.combo;

    // Hue shift kicks in at 100 combo and keeps creeping.
    const hueTarget = combo >= 100 ? clamp((combo - 100) / 200, 0, 1) * 46 + Math.sin(this.t * 0.12) * 6 : 0;
    this.hueShift = lerp(this.hueShift, hueTarget, 1 - Math.pow(0.001, dt));

    this.flash *= Math.pow(0.0009, dt);
    if (this.flash < 0.002) this.flash = 0;

    // Beat-locked breathing of the judgement line.
    const beat = engine.beatIndex;
    if (beat !== this.lastBeat) {
      this.lastBeat = beat;
      this.linePulse = Math.min(1.5, this.linePulse + 0.62);
      this.background.pulse(0.6);
    }
    const phase = engine.beatPhase;
    const breathe = Math.pow(1 - phase, 2.4) * 0.45;
    this.linePulse = Math.max(breathe, this.linePulse * Math.pow(0.004, dt));

    this.comboScale = lerp(this.comboScale, 1, 1 - Math.pow(0.0008, dt));
    this.displayScore = lerp(this.displayScore, engine.scoring.score, 1 - Math.pow(0.0005, dt));
    if (Math.abs(this.displayScore - engine.scoring.score) < 2) this.displayScore = engine.scoring.score;

    // Screen shake: random walk with exponential decay.
    this.shakeAmp *= Math.pow(0.0015, dt);
    if (this.shakeAmp < 0.05) this.shakeAmp = 0;
    if (this.shakeAmp > 0) {
      this.shakeX = (Math.random() - 0.5) * 2 * this.shakeAmp * this.dpr;
      this.shakeY = (Math.random() - 0.5) * 2 * this.shakeAmp * this.dpr;
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
    }

    const decay = Math.pow(0.02, dt);
    this.bursts = this.bursts.filter((b) => (b.life *= decay) > 0.02);
    this.ticks = this.ticks.filter((t) => (t.life -= dt * 0.5) > 0);
    if (this.ticks.length > 60) this.ticks.splice(0, this.ticks.length - 60);
    if (this.popup) {
      this.popup.life -= dt * 1.7;
      if (this.popup.life <= 0) this.popup = null;
    }
  }

  /** Combo >= 50: soft inward glow around the whole screen. */
  private drawEdgeGlow(ctx: CanvasRenderingContext2D, l: Layout, strength: number): void {
    if (strength <= 0.01) return;
    const hue = 196 + this.hueShift;
    const thickness = Math.min(l.width, l.height) * 0.13;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const edges: [number, number, number, number, [number, number, number, number]][] = [
      [0, 0, l.width, thickness, [0, 0, 0, thickness]],
      [0, l.height - thickness, l.width, thickness, [0, l.height, 0, l.height - thickness]],
      [0, 0, thickness, l.height, [0, 0, thickness, 0]],
      [l.width - thickness, 0, thickness, l.height, [l.width, 0, l.width - thickness, 0]],
    ];
    for (const [x, y, w, h, [gx0, gy0, gx1, gy1]] of edges) {
      const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      g.addColorStop(0, `hsla(${hue}, 100%, 66%, ${0.3 * strength})`);
      g.addColorStop(1, `hsla(${hue}, 100%, 66%, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
  }

  dispose(): void {
    this.post.dispose();
    this.output.remove();
  }
}
