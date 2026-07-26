import type { GameEngine } from '../game/GameEngine';
import { JUDGEMENT_COLORS, JUDGEMENT_LABELS } from '../game/Judge';
import { clamp, lerp, TAU, type Judgement, type RuntimeNote } from '../types';
import {
  isSpecialLane,
  laneCenterAt,
  laneEdges,
  laneHue,
  project,
  projectX,
  type Layout,
} from './Layout';

export const FONT_UI = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", sans-serif';
export const FONT_NUM = 'ui-monospace, "Cascadia Mono", "SF Mono", Consolas, monospace';

export interface LineBurst {
  lane: number;
  /** 0..1, 1 = just happened */
  life: number;
  judgement: Judgement;
}

export interface JudgementPopup {
  judgement: Judgement;
  life: number;
  error: number | null;
}

export interface ErrorTick {
  error: number;
  life: number;
  judgement: Judgement;
}

export interface VisualState {
  hueShift: number;
  intensity: number;
  edgeGlow: number;
  linePulse: number;
  bursts: LineBurst[];
  popup: JudgementPopup | null;
  ticks: ErrorTick[];
  comboScale: number;
  displayScore: number;
  hidden: boolean;
  ghost: boolean;
  lowEnergy: number;
  highEnergy: number;
  /** seconds, for continuous animation */
  t: number;
}

const TRAIL_STEPS = 6;
/** Visual thickness of a tap slab, as a fraction of the travel time. */
const SLAB_DEPTH = 0.055;

/**
 * Draws the playfield as a tilted 2.5D runway: lanes converge on a vanishing point,
 * notes are perspective-projected slabs that grow as they approach, and the judgement
 * line sits across the near plane. Everything lands on the offscreen scene canvas so
 * the bloom/chromatic pass picks it all up.
 */
export class PlayfieldLayer {
  /** Reused so the per-frame draw allocates nothing. */
  private readonly visible: RuntimeNote[] = [];

  draw(ctx: CanvasRenderingContext2D, engine: GameEngine, l: Layout, vs: VisualState): void {
    const travel = engine.travelMs;
    const from = engine.renderTime - 260;
    const to = engine.renderTime + travel + 300;

    this.visible.length = 0;
    engine.forEachVisible(from, to, (n) => this.visible.push(n));

    this.drawRunway(ctx, engine, l, vs, travel);
    // Painter's algorithm: the far end of the runway first, near notes over the top.
    for (let i = this.visible.length - 1; i >= 0; i--) {
      const n = this.visible[i];
      if (n.type === 'hold') this.drawHoldBody(ctx, engine, l, vs, travel, n);
      else if (n.type === 'slide') this.drawSlideBody(ctx, engine, l, vs, travel, n);
    }
    for (let i = this.visible.length - 1; i >= 0; i--) {
      const n = this.visible[i];
      if (n.headJudged) continue;
      this.drawNote(ctx, engine, l, vs, travel, n);
    }
    this.drawJudgementLine(ctx, l, vs);
    this.drawReceptors(ctx, engine, l, vs);
    this.drawHud(ctx, engine, l, vs);
  }

  /** Travel parameter for a chart time: 0 at the horizon, 1 on the judgement line. */
  private pOf(t: number, engine: GameEngine, travel: number): number {
    return 1 - (t - engine.renderTime) / travel;
  }

  /* --------------------------------- runway --------------------------------- */

  private drawRunway(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    l: Layout,
    vs: VisualState,
    travel: number,
  ): void {
    const h = vs.hueShift;
    const near = project(l, 1);
    const far = project(l, 0);

    // Field floor as a trapezoid between the far and near planes.
    const nearL = projectX(l, l.fieldLeft, near.scale);
    const nearR = projectX(l, l.fieldLeft + l.fieldWidth, near.scale);
    const farL = projectX(l, l.fieldLeft, far.scale);
    const farR = projectX(l, l.fieldLeft + l.fieldWidth, far.scale);

    const floor = ctx.createLinearGradient(0, far.y, 0, near.y);
    floor.addColorStop(0, 'rgba(4,7,20,0.16)');
    floor.addColorStop(0.5, 'rgba(3,5,16,0.56)');
    floor.addColorStop(1, 'rgba(2,4,14,0.88)');
    ctx.fillStyle = floor;
    ctx.beginPath();
    ctx.moveTo(farL, far.y);
    ctx.lineTo(farR, far.y);
    ctx.lineTo(nearR, near.y);
    ctx.lineTo(nearL, near.y);
    ctx.closePath();
    ctx.fill();

    // Per-lane tint + pressed column, both as trapezoids.
    for (let lane = 0; lane < l.keyMode; lane++) {
      const hue = laneHue(lane, l.keyMode) + h;
      const nf = laneEdges(l, lane, near.scale);
      const ff = laneEdges(l, lane, far.scale);

      if (isSpecialLane(lane, l.keyMode)) {
        ctx.fillStyle = `hsla(${hue}, 70%, 60%, 0.05)`;
        ctx.beginPath();
        ctx.moveTo(ff.x0, far.y);
        ctx.lineTo(ff.x1, far.y);
        ctx.lineTo(nf.x1, near.y);
        ctx.lineTo(nf.x0, near.y);
        ctx.closePath();
        ctx.fill();
      }

      if (engine.pressed[lane]) {
        // Light column rising from the near plane back down the runway.
        const midP = 0.52;
        const mid = project(l, midP);
        const mf = laneEdges(l, lane, mid.scale);
        const g = ctx.createLinearGradient(0, near.y, 0, mid.y);
        g.addColorStop(0, `hsla(${hue}, 96%, 66%, ${0.34 + vs.intensity * 0.22})`);
        g.addColorStop(1, `hsla(${hue}, 96%, 66%, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(mf.x0, mid.y);
        ctx.lineTo(mf.x1, mid.y);
        ctx.lineTo(nf.x1, near.y);
        ctx.lineTo(nf.x0, near.y);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Converging lane dividers.
    ctx.lineWidth = 1;
    for (let lane = 0; lane <= l.keyMode; lane++) {
      const x = l.fieldLeft + lane * l.laneWidth;
      const grad = ctx.createLinearGradient(0, far.y, 0, near.y);
      grad.addColorStop(0, 'hsla(210, 60%, 70%, 0.02)');
      grad.addColorStop(1, `hsla(${200 + h}, 60%, 72%, 0.16)`);
      ctx.strokeStyle = grad;
      ctx.beginPath();
      ctx.moveTo(projectX(l, x, far.scale), far.y);
      ctx.lineTo(projectX(l, x, near.scale), near.y);
      ctx.stroke();
    }

    // Beat rungs marching toward the camera — the strongest depth cue there is.
    const beatMs = 60_000 / Math.max(20, engine.chart.bpm);
    const firstBeat = Math.ceil((engine.renderTime - engine.chart.offset) / beatMs);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 40; i++) {
      const bt = engine.chart.offset + (firstBeat + i) * beatMs;
      const p = this.pOf(bt, engine, travel);
      if (p < -0.02) break;
      if (p > 1) continue;
      const pr = project(l, p);
      const measure = ((firstBeat + i) % 4 + 4) % 4 === 0;
      const a = (measure ? 0.24 : 0.09) * (0.25 + pr.scale * 0.75);
      ctx.strokeStyle = `hsla(${196 + h}, 90%, 68%, ${a})`;
      ctx.lineWidth = measure ? 1.8 * pr.scale : 1 * pr.scale;
      ctx.beginPath();
      ctx.moveTo(projectX(l, l.fieldLeft, pr.scale), pr.y);
      ctx.lineTo(projectX(l, l.fieldLeft + l.fieldWidth, pr.scale), pr.y);
      ctx.stroke();
    }
    ctx.restore();

    // Field walls: vertical light planes along the outer edges, tapering with distance.
    for (const [i, edgeX] of [l.fieldLeft, l.fieldLeft + l.fieldWidth].entries()) {
      const hue = laneHue(i === 0 ? 0 : l.keyMode - 1, l.keyMode) + h;
      const nx = projectX(l, edgeX, near.scale);
      const fx = projectX(l, edgeX, far.scale);
      const wall = ctx.createLinearGradient(0, far.y, 0, near.y);
      wall.addColorStop(0, `hsla(${hue}, 90%, 62%, 0)`);
      wall.addColorStop(1, `hsla(${hue}, 95%, 68%, ${0.3 + vs.intensity * 0.32})`);
      ctx.strokeStyle = wall;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(fx, far.y);
      ctx.lineTo(nx, near.y);
      ctx.stroke();
    }

    // Horizon haze so notes fade in rather than pop.
    if (l.perspective > 0.02) {
      const haze = ctx.createLinearGradient(0, far.y - 30, 0, far.y + l.height * 0.18);
      haze.addColorStop(0, `hsla(${240 + h}, 60%, 12%, 0.95)`);
      haze.addColorStop(1, 'hsla(240, 60%, 10%, 0)');
      ctx.fillStyle = haze;
      ctx.fillRect(0, far.y - 30, l.width, l.height * 0.18 + 30);
    }
  }

  /** Hidden mod: fade out as the note nears the line. */
  private noteAlpha(p: number, vs: VisualState): number {
    if (!vs.hidden) return 1;
    return clamp((p - 0.48) / -0.3 + 1, 0, 1);
  }

  /* ------------------------------ hold / slide ------------------------------ */

  private drawHoldBody(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    l: Layout,
    vs: VisualState,
    travel: number,
    n: RuntimeNote,
  ): void {
    const hue = laneHue(n.lane, l.keyMode) + vs.hueShift;
    let pHead = this.pOf(n.t, engine, travel);
    const pTail = this.pOf(n.t + n.d, engine, travel);
    // While held, the consumed part is eaten by the judgement line.
    if (n.holding) pHead = Math.min(pHead, 1);
    if (pTail > 1.15) return;

    const nearP = Math.min(pHead, 1.12);
    const a = this.noteAlpha(Math.max(pTail, 0), vs) * (n.broken ? 0.26 : 1);
    if (a <= 0.01) return;

    const dead = n.broken || (n.headJudgement === 'miss' && !n.holding);
    const sat = dead ? 6 : 92;
    const lum = dead ? 40 : 58;

    // Subdivide the body so the taper follows the perspective curve rather than
    // being a straight-sided quad.
    const SEGS = 10;
    ctx.beginPath();
    for (let i = 0; i <= SEGS; i++) {
      const p = lerp(pTail, nearP, i / SEGS);
      const pr = project(l, p);
      const e = laneEdges(l, n.lane, pr.scale);
      const inset = (e.x1 - e.x0) * 0.16;
      const x = e.x0 + inset;
      if (i === 0) ctx.moveTo(x, pr.y);
      else ctx.lineTo(x, pr.y);
    }
    for (let i = SEGS; i >= 0; i--) {
      const p = lerp(pTail, nearP, i / SEGS);
      const pr = project(l, p);
      const e = laneEdges(l, n.lane, pr.scale);
      const inset = (e.x1 - e.x0) * 0.16;
      ctx.lineTo(e.x1 - inset, pr.y);
    }
    ctx.closePath();

    const yTail = project(l, pTail).y;
    const yHead = project(l, nearP).y;
    const g = ctx.createLinearGradient(0, yTail, 0, yHead);
    g.addColorStop(0, `hsla(${hue}, ${sat}%, ${lum}%, ${0.2 * a})`);
    g.addColorStop(1, `hsla(${hue}, ${sat}%, ${lum + 14}%, ${(n.holding ? 0.72 : 0.5) * a})`);
    ctx.fillStyle = g;
    ctx.fill();

    if (!dead) {
      ctx.save();
      ctx.clip();
      ctx.globalCompositeOperation = 'lighter';
      // Energy pulses running down the body toward the player.
      for (let k = 0; k < 4; k++) {
        const phase = ((vs.t * 0.55 + k * 0.25) % 1);
        const p = lerp(pTail, nearP, phase);
        const pr = project(l, p);
        const e = laneEdges(l, n.lane, pr.scale);
        const band = 16 * pr.scale;
        const sg = ctx.createLinearGradient(0, pr.y - band, 0, pr.y + band);
        sg.addColorStop(0, `hsla(${hue}, 100%, 84%, 0)`);
        sg.addColorStop(0.5, `hsla(${hue}, 100%, 86%, ${(n.holding ? 0.34 : 0.18) * a})`);
        sg.addColorStop(1, `hsla(${hue}, 100%, 84%, 0)`);
        ctx.fillStyle = sg;
        ctx.fillRect(e.x0, pr.y - band, e.x1 - e.x0, band * 2);
      }
      ctx.restore();
    }

    ctx.strokeStyle = `hsla(${hue}, ${sat}%, ${lum + 26}%, ${0.45 * a})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Tail cap
    if (!n.tailJudged && pTail > -0.05 && pTail < 1.1) {
      const pr = project(l, pTail);
      const e = laneEdges(l, n.lane, pr.scale);
      ctx.fillStyle = `hsla(${hue}, ${sat}%, ${lum + 30}%, ${0.9 * a})`;
      ctx.fillRect(e.x0, pr.y - 3 * pr.scale, e.x1 - e.x0, 6 * pr.scale);
    }

    if (n.holding) this.drawHoldArcs(ctx, l, n.lane, hue, vs.t);
  }

  private drawHoldArcs(ctx: CanvasRenderingContext2D, l: Layout, lane: number, hue: number, t: number): void {
    const e = laneEdges(l, lane, 1);
    const top = project(l, 0.72).y;
    for (const [i, x] of [e.x0, e.x1].entries()) {
      const segs = 9;
      ctx.strokeStyle = `hsla(${hue}, 100%, 78%, ${0.32 + Math.random() * 0.28})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, l.judgeY);
      for (let s = 1; s <= segs; s++) {
        const q = s / segs;
        const jitter = Math.sin(t * 60 + s * 4.1 + i * 7 + q * 30) * 5.5 * (1 - Math.abs(q - 0.5) * 1.2);
        ctx.lineTo(x + jitter, lerp(l.judgeY, top, q));
      }
      ctx.stroke();
    }
  }

  private drawSlideBody(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    l: Layout,
    vs: VisualState,
    travel: number,
    n: RuntimeNote,
  ): void {
    const hueA = laneHue(n.lane, l.keyMode) + vs.hueShift;
    const hueB = laneHue(n.toLane, l.keyMode) + vs.hueShift;
    const pHead = this.pOf(n.t, engine, travel);
    const pTail = this.pOf(n.t + n.d, engine, travel);
    if (pTail > 1.15 || pHead < -0.15) return;
    const a = this.noteAlpha(Math.max(pTail, 0), vs);
    if (a <= 0.01) return;

    const dead = n.headJudgement === 'miss' || n.tailJudgement === 'miss';
    const SEGS = 12;

    // A ribbon sweeping across lanes as it comes toward the player.
    ctx.beginPath();
    for (let i = 0; i <= SEGS; i++) {
      const q = i / SEGS;
      const p = lerp(pTail, pHead, q);
      const pr = project(l, p);
      const cx = laneCenterAt(l, lerp(n.toLane, n.lane, q), pr.scale);
      const half = l.laneWidth * lerp(0.17, 0.3, q) * pr.scale;
      if (i === 0) ctx.moveTo(cx - half, pr.y);
      else ctx.lineTo(cx - half, pr.y);
    }
    for (let i = SEGS; i >= 0; i--) {
      const q = i / SEGS;
      const p = lerp(pTail, pHead, q);
      const pr = project(l, p);
      const cx = laneCenterAt(l, lerp(n.toLane, n.lane, q), pr.scale);
      const half = l.laneWidth * lerp(0.17, 0.3, q) * pr.scale;
      ctx.lineTo(cx + half, pr.y);
    }
    ctx.closePath();

    const g = ctx.createLinearGradient(0, project(l, pTail).y, 0, project(l, pHead).y);
    g.addColorStop(0, `hsla(${hueB}, ${dead ? 5 : 95}%, ${dead ? 38 : 66}%, ${0.16 * a})`);
    g.addColorStop(1, `hsla(${hueA}, ${dead ? 5 : 95}%, ${dead ? 38 : 62}%, ${0.55 * a})`);
    ctx.fillStyle = g;
    ctx.fill();

    // Chevrons riding the ribbon
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const dir = Math.sign(n.toLane - n.lane) || 1;
    for (let i = 1; i <= 3; i++) {
      const q = (i / 4 + ((vs.t * 0.8) % 0.25)) % 1;
      const p = lerp(pTail, pHead, q);
      const pr = project(l, p);
      const cx = laneCenterAt(l, lerp(n.toLane, n.lane, q), pr.scale);
      const s = l.laneWidth * 0.2 * pr.scale;
      ctx.strokeStyle = `hsla(${lerp(hueB, hueA, q)}, 100%, 86%, ${0.55 * a * (1 - Math.abs(q - 0.5))})`;
      ctx.lineWidth = 2.2 * pr.scale;
      ctx.beginPath();
      ctx.moveTo(cx - s * dir, pr.y + s * 0.55);
      ctx.lineTo(cx + s * dir, pr.y);
      ctx.lineTo(cx - s * dir, pr.y - s * 0.55);
      ctx.stroke();
    }
    ctx.restore();

    if (!n.tailJudged && pTail > -0.05) {
      const pr = project(l, pTail);
      const cx = laneCenterAt(l, n.toLane, pr.scale);
      ctx.fillStyle = `hsla(${hueB}, ${dead ? 5 : 100}%, ${dead ? 40 : 76}%, ${0.9 * a})`;
      ctx.beginPath();
      ctx.ellipse(cx, pr.y, l.laneWidth * 0.2 * pr.scale, 4 * pr.scale, 0, 0, TAU);
      ctx.fill();
    }
  }

  /* ---------------------------------- notes --------------------------------- */

  private drawNote(
    ctx: CanvasRenderingContext2D,
    engine: GameEngine,
    l: Layout,
    vs: VisualState,
    travel: number,
    n: RuntimeNote,
  ): void {
    const p = this.pOf(n.t, engine, travel);
    if (p < -0.06 || p > 1.12) return;
    const a = this.noteAlpha(p, vs);
    if (a <= 0.01) return;

    const hue = laneHue(n.lane, l.keyMode) + vs.hueShift;
    const near = project(l, p);
    const back = project(l, p - SLAB_DEPTH);
    const eNear = laneEdges(l, n.lane, near.scale);
    const eBack = laneEdges(l, n.lane, back.scale);
    const padN = (eNear.x1 - eNear.x0) * 0.1;
    const padB = (eBack.x1 - eBack.x0) * 0.1;
    const x0n = eNear.x0 + padN;
    const x1n = eNear.x1 - padN;
    const x0b = eBack.x0 + padB;
    const x1b = eBack.x1 - padB;
    const hNear = l.noteHeight * near.scale;

    /* ---- motion trail: ghosts receding up the runway ---- */
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Faster scroll => the same pixel trail covers more travel, so it reads longer.
    const trailSpan = clamp(190 / travel, 0.04, 0.4);
    for (let i = TRAIL_STEPS; i >= 1; i--) {
      const q = i / TRAIL_STEPS;
      const tp = p - trailSpan * q;
      if (tp < -0.05) continue;
      const pr = project(l, tp);
      const e = laneEdges(l, n.lane, pr.scale);
      const shrink = (e.x1 - e.x0) * (0.1 + q * 0.16);
      const ta = a * (1 - q) * 0.26;
      if (ta < 0.008) continue;
      ctx.fillStyle = `hsla(${hue}, 100%, ${64 + q * 12}%, ${ta})`;
      const th = l.noteHeight * pr.scale * (1 - q * 0.35);
      ctx.fillRect(e.x0 + shrink, pr.y - th / 2, e.x1 - e.x0 - shrink * 2, th);
    }
    ctx.restore();

    /* ---- glow halo ---- */
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const cx = (x0n + x1n) / 2;
    const rad = (x1n - x0n) * 0.9;
    const glow = ctx.createRadialGradient(cx, near.y, 0, cx, near.y, rad);
    glow.addColorStop(0, `hsla(${hue}, 100%, 70%, ${0.36 * a * near.scale})`);
    glow.addColorStop(1, `hsla(${hue}, 100%, 70%, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(cx - rad, near.y - rad, rad * 2, rad * 2);
    ctx.restore();

    /* ---- top face: the quad you see looking down the tilted plane ---- */
    ctx.beginPath();
    ctx.moveTo(x0b, back.y);
    ctx.lineTo(x1b, back.y);
    ctx.lineTo(x1n, near.y);
    ctx.lineTo(x0n, near.y);
    ctx.closePath();
    const top = ctx.createLinearGradient(0, back.y, 0, near.y);
    top.addColorStop(0, `hsla(${hue}, 92%, 46%, ${a})`);
    top.addColorStop(1, `hsla(${hue}, 100%, 76%, ${a})`);
    ctx.fillStyle = top;
    ctx.fill();

    /* ---- front face: gives the slab visible thickness ---- */
    ctx.beginPath();
    ctx.moveTo(x0n, near.y);
    ctx.lineTo(x1n, near.y);
    ctx.lineTo(x1n, near.y + hNear * 0.5);
    ctx.lineTo(x0n, near.y + hNear * 0.5);
    ctx.closePath();
    ctx.fillStyle = `hsla(${hue - 14}, 88%, 34%, ${a})`;
    ctx.fill();

    /* ---- leading edge highlight ---- */
    ctx.fillStyle = `rgba(255,255,255,${0.9 * a})`;
    ctx.fillRect(x0n, near.y - Math.max(1, hNear * 0.09), x1n - x0n, Math.max(1.4, hNear * 0.16));

    /* ---- type markers ---- */
    if (n.type === 'hold') {
      ctx.fillStyle = `rgba(255,255,255,${0.5 * a})`;
      const w = (x1n - x0n) * 0.2;
      for (let i = -1; i <= 1; i++) {
        ctx.fillRect((x0n + x1n) / 2 + i * w - 1, back.y, 2, near.y - back.y);
      }
    } else if (n.type === 'slide') {
      const dir = Math.sign(n.toLane - n.lane) || 1;
      const mx = (x0n + x1n) / 2;
      const my = (back.y + near.y) / 2;
      const s = Math.max(4, (x1n - x0n) * 0.16);
      ctx.strokeStyle = `rgba(255,255,255,${0.92 * a})`;
      ctx.lineWidth = Math.max(1.4, 2.2 * near.scale);
      ctx.beginPath();
      ctx.moveTo(mx - s * dir, my - s * 0.6);
      ctx.lineTo(mx + s * dir, my);
      ctx.lineTo(mx - s * dir, my + s * 0.6);
      ctx.stroke();
    }
  }

  /* ------------------------------ judgement line ---------------------------- */

  private drawJudgementLine(ctx: CanvasRenderingContext2D, l: Layout, vs: VisualState): void {
    const y = l.judgeY;
    const pulse = vs.linePulse;
    const thickness = 3 + pulse * 5 + vs.lowEnergy * 4;
    const spread = 26 + pulse * 34 + vs.lowEnergy * 26;
    const hue = 196 + vs.hueShift;
    const left = l.fieldLeft;
    const right = l.fieldLeft + l.fieldWidth;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const band = ctx.createLinearGradient(0, y - spread, 0, y + spread);
    band.addColorStop(0, `hsla(${hue}, 100%, 65%, 0)`);
    band.addColorStop(0.5, `hsla(${hue + 20}, 100%, 70%, ${0.3 + pulse * 0.3 + vs.intensity * 0.15})`);
    band.addColorStop(1, `hsla(${hue}, 100%, 65%, 0)`);
    ctx.fillStyle = band;
    ctx.fillRect(left - 30, y - spread, l.fieldWidth + 60, spread * 2);

    const core = ctx.createLinearGradient(left - 24, 0, right + 24, 0);
    core.addColorStop(0, `hsla(${hue - 10}, 100%, 72%, 0.15)`);
    core.addColorStop(0.5, `hsla(${hue + 30}, 100%, 92%, 0.96)`);
    core.addColorStop(1, `hsla(${hue - 10}, 100%, 72%, 0.15)`);
    ctx.fillStyle = core;
    ctx.fillRect(left - 24, y - thickness / 2, l.fieldWidth + 48, thickness);

    for (const b of vs.bursts) {
      const cx = laneCenterAt(l, clamp(b.lane, 0, l.keyMode - 1), 1);
      const col = JUDGEMENT_COLORS[b.judgement];
      const t = b.life;
      const reach = (1 - t) * l.fieldWidth * 0.85 + 30;
      const alpha = t * t * 0.9;
      const lh = 2 + t * 12;
      for (const dir of [-1, 1]) {
        const g = ctx.createLinearGradient(cx, y, cx + dir * reach, y);
        g.addColorStop(0, hexWithAlpha(col, alpha));
        g.addColorStop(0.35, hexWithAlpha(col, alpha * 0.5));
        g.addColorStop(1, hexWithAlpha(col, 0));
        ctx.fillStyle = g;
        ctx.fillRect(Math.min(cx, cx + dir * reach), y - lh / 2, reach, lh);
      }
      // Flare receding back up the runway from the struck lane.
      const e = laneEdges(l, clamp(b.lane, 0, l.keyMode - 1), 1);
      const vg = ctx.createLinearGradient(0, y - 170 * t, 0, y + 40 * t);
      vg.addColorStop(0, hexWithAlpha(col, 0));
      vg.addColorStop(0.72, hexWithAlpha(col, alpha * 0.45));
      vg.addColorStop(1, hexWithAlpha(col, 0));
      ctx.fillStyle = vg;
      ctx.fillRect(e.x0, y - 170 * t, e.x1 - e.x0, 210 * t);
    }

    ctx.restore();
  }

  private drawReceptors(ctx: CanvasRenderingContext2D, engine: GameEngine, l: Layout, vs: VisualState): void {
    const y = l.judgeY;
    for (let lane = 0; lane < l.keyMode; lane++) {
      const hue = laneHue(lane, l.keyMode) + vs.hueShift;
      const e = laneEdges(l, lane, 1);
      const inset = (e.x1 - e.x0) * 0.1;
      const x = e.x0 + inset;
      const w = e.x1 - e.x0 - inset * 2;
      const h = l.noteHeight * 1.05;
      const on = engine.pressed[lane];

      ctx.save();
      ctx.strokeStyle = `hsla(${hue}, 90%, ${on ? 88 : 62}%, ${on ? 0.95 : 0.38})`;
      ctx.lineWidth = on ? 2.6 : 1.4;
      roundRect(ctx, x, y - h / 2, w, h, 5);
      ctx.stroke();

      if (on) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `hsla(${hue}, 100%, 70%, 0.32)`;
        roundRect(ctx, x, y - h / 2, w, h, 5);
        ctx.fill();
      }

      if (vs.ghost && on) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.6;
        roundRect(ctx, x - 5, y - h / 2 - 5, w + 10, h + 10, 8);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  /* ------------------------------------ HUD --------------------------------- */

  private drawHud(ctx: CanvasRenderingContext2D, engine: GameEngine, l: Layout, vs: VisualState): void {
    const s = engine.scoring;
    const cx = l.width / 2;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (s.combo > 1) {
      const y = l.height * 0.3;
      ctx.save();
      ctx.translate(cx, y);
      ctx.scale(vs.comboScale, vs.comboScale);
      ctx.globalCompositeOperation = 'lighter';
      const grad = ctx.createLinearGradient(0, -34, 0, 34);
      grad.addColorStop(0, `hsla(${48 + vs.hueShift}, 100%, 92%, 0.98)`);
      grad.addColorStop(1, `hsla(${28 + vs.hueShift}, 100%, 62%, 0.92)`);
      ctx.fillStyle = grad;
      ctx.font = `800 ${Math.round(l.laneWidth * 0.72 + 24)}px ${FONT_NUM}`;
      ctx.fillText(String(s.combo), 0, 0);
      ctx.font = `600 ${Math.round(l.laneWidth * 0.22 + 8)}px ${FONT_UI}`;
      ctx.fillStyle = `hsla(${44 + vs.hueShift}, 90%, 84%, 0.62)`;
      ctx.fillText('COMBO', 0, l.laneWidth * 0.5 + 12);
      ctx.restore();
    }

    if (vs.popup && vs.popup.life > 0) {
      const p = vs.popup;
      const a = clamp(p.life * 1.6, 0, 1);
      const rise = (1 - p.life) * 16;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.font = `800 ${Math.round(l.laneWidth * 0.4 + 12)}px ${FONT_UI}`;
      ctx.fillStyle = hexWithAlpha(JUDGEMENT_COLORS[p.judgement], a);
      ctx.fillText(JUDGEMENT_LABELS[p.judgement], cx, l.height * 0.62 - rise);
      if (p.error !== null && p.judgement !== 'miss') {
        ctx.font = `600 ${Math.round(l.laneWidth * 0.19 + 7)}px ${FONT_NUM}`;
        ctx.fillStyle = `rgba(255,255,255,${a * 0.55})`;
        ctx.fillText(`${p.error > 0 ? '+' : ''}${p.error.toFixed(0)}ms`, cx, l.height * 0.62 - rise + 24);
      }
      ctx.restore();
    }

    /* ---- score / accuracy ---- */
    ctx.textAlign = 'right';
    ctx.font = `700 34px ${FONT_NUM}`;
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fillText(String(Math.round(vs.displayScore)).padStart(7, '0'), l.width - 28, 42);
    ctx.font = `600 15px ${FONT_NUM}`;
    ctx.fillStyle = 'rgba(190,205,235,0.82)';
    ctx.fillText(`${(s.projectedAccuracy * 100).toFixed(2)}%`, l.width - 28, 70);
    ctx.font = `600 12px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(160,178,215,0.6)';
    ctx.fillText(`MAX ${s.maxCombo}`, l.width - 28, 90);

    /* ---- chart info ---- */
    ctx.textAlign = 'left';
    ctx.font = `700 17px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(engine.chart.title, 28, 38);
    ctx.font = `500 12px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(170,186,220,0.68)';
    ctx.fillText(
      `${engine.chart.artist}  ·  ${engine.chart.difficulty} ${engine.chart.level}  ·  ${engine.keyMode}K  ·  OD ${engine.chart.od}`,
      28,
      59,
    );
    if (engine.mods.length) {
      ctx.font = `700 12px ${FONT_UI}`;
      ctx.fillStyle = `hsla(${44 + vs.hueShift}, 95%, 72%, 0.9)`;
      ctx.fillText(engine.mods.join(' + '), 28, 79);
    }

    /* ---- judgement counters ---- */
    const rows: [string, number, string][] = [
      ['PERFECT', s.counts.perfect, JUDGEMENT_COLORS.perfect],
      ['GREAT', s.counts.great, JUDGEMENT_COLORS.great],
      ['GOOD', s.counts.good, JUDGEMENT_COLORS.good],
      ['BAD', s.counts.bad, JUDGEMENT_COLORS.bad],
      ['MISS', s.counts.miss, JUDGEMENT_COLORS.miss],
    ];
    rows.forEach(([label, value, color], i) => {
      const y = l.height * 0.46 + i * 18;
      ctx.textAlign = 'left';
      ctx.font = `600 11px ${FONT_UI}`;
      ctx.fillStyle = hexWithAlpha(color, 0.85);
      ctx.fillText(label, 28, y);
      ctx.textAlign = 'right';
      ctx.font = `700 12px ${FONT_NUM}`;
      ctx.fillText(String(value), 108, y);
    });

    /* ---- timing error meter ---- */
    const meterY = l.judgeY + 46;
    const meterW = Math.min(300, l.fieldWidth);
    const w = engine.windows;
    ctx.globalAlpha = 0.9;
    for (const [win, color] of [
      [w.bad, JUDGEMENT_COLORS.bad],
      [w.good, JUDGEMENT_COLORS.good],
      [w.great, JUDGEMENT_COLORS.great],
      [w.perfect, JUDGEMENT_COLORS.perfect],
    ] as [number, string][]) {
      const halfW = (win / w.bad) * (meterW / 2);
      ctx.fillStyle = hexWithAlpha(color, 0.16);
      ctx.fillRect(cx - halfW, meterY - 4, halfW * 2, 8);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(cx - 0.5, meterY - 8, 1, 16);
    for (const tick of vs.ticks) {
      const px = clamp(tick.error / w.bad, -1, 1) * (meterW / 2);
      ctx.fillStyle = hexWithAlpha(JUDGEMENT_COLORS[tick.judgement], tick.life * 0.9);
      ctx.fillRect(cx + px - 1, meterY - 7, 2, 14);
    }
    ctx.globalAlpha = 1;

    /* ---- progress bar ---- */
    const total = Math.max(1, engine.chart.duration);
    const prog = clamp(engine.songTime / total, 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.fillRect(0, l.height - 4, l.width, 4);
    const pg = ctx.createLinearGradient(0, 0, l.width * prog, 0);
    pg.addColorStop(0, `hsla(${196 + vs.hueShift}, 100%, 62%, 0.9)`);
    pg.addColorStop(1, `hsla(${320 + vs.hueShift}, 100%, 68%, 0.9)`);
    ctx.fillStyle = pg;
    ctx.fillRect(0, l.height - 4, l.width * prog, 4);

    ctx.restore();
  }
}

/* --------------------------------- helpers --------------------------------- */

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** #rrggbb -> rgba() with the given alpha. */
export function hexWithAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1)})`;
}
