import { clamp, lerp, type KeyMode } from '../types';

/* -------------------------------------------------------------------------- *
 *  Playfield geometry, with an optional 2.5D perspective projection.
 *
 *  The field is a flat plane tilted away from the camera: lanes converge toward a
 *  vanishing point near the top, notes shrink with distance, and the judgement line
 *  sits on the near plane at full width. It is a real perspective divide, not a
 *  skew — but only ever applied to the *presentation*. Note times, judgement and
 *  scoring are untouched, because `project()` is a monotonic remap of the same
 *  0..1 travel parameter the flat renderer uses.
 * -------------------------------------------------------------------------- */

export interface Layout {
  width: number;
  height: number;
  keyMode: number;
  /** lane width on the near plane (at the judgement line) */
  laneWidth: number;
  fieldLeft: number;
  fieldWidth: number;
  /** y of the judgement line — the near plane */
  judgeY: number;
  /** note thickness on the near plane */
  noteHeight: number;
  /** y where notes enter; the horizon when perspective is on */
  spawnY: number;
  /** x of the vanishing point */
  vanishX: number;
  /** perspective strength, 0 = flat scroller */
  perspective: number;
  /** projection depth derived from `perspective` */
  depth: number;
  /** scale of the far plane; 1 when flat */
  farScale: number;
}

export function computeLayout(
  width: number,
  height: number,
  keyMode: KeyMode,
  perspective = 0,
): Layout {
  const maxField = Math.min(width * 0.66, 820);
  const laneWidth = clamp(maxField / keyMode, 34, 128);
  const fieldWidth = laneWidth * keyMode;
  const fieldLeft = (width - fieldWidth) / 2;
  const judgeY = Math.round(height * 0.855);

  const k = clamp(perspective, 0, 1);
  // 2.7 is where the runway reads as three-dimensional without crushing far notes
  // into an unreadable band at the horizon.
  const depth = 2.7 * k;
  const horizonY = height * 0.15;

  return {
    width,
    height,
    keyMode,
    laneWidth,
    fieldLeft,
    fieldWidth,
    judgeY,
    noteHeight: clamp(laneWidth * 0.34, 14, 34),
    spawnY: lerp(-60, horizonY, k),
    vanishX: width / 2,
    perspective: k,
    depth,
    farScale: 1 / (1 + depth),
  };
}

export interface Projected {
  /** screen y */
  y: number;
  /** perspective scale, 1 on the near plane */
  scale: number;
}

/**
 * Project a travel parameter (0 = just spawned / farthest, 1 = on the judgement line).
 * Values outside 0..1 extrapolate, which is what lets notes fly past the line.
 */
export function project(l: Layout, p: number): Projected {
  if (l.depth <= 1e-6) return { y: lerp(l.spawnY, l.judgeY, p), scale: 1 };
  const z = 1 + l.depth * (1 - p);
  const scale = 1 / z;
  // Renormalise so scale=farScale lands on spawnY and scale=1 lands on judgeY.
  const u = (scale - l.farScale) / (1 - l.farScale);
  return { y: lerp(l.spawnY, l.judgeY, u), scale };
}

export const laneX = (l: Layout, lane: number): number => l.fieldLeft + lane * l.laneWidth;
export const laneCenter = (l: Layout, lane: number): number => l.fieldLeft + (lane + 0.5) * l.laneWidth;

/** Horizontal edges of a lane at a given perspective scale. */
export function laneEdges(l: Layout, lane: number, scale: number): { x0: number; x1: number } {
  const cx = l.vanishX;
  const a = laneX(l, lane);
  const b = a + l.laneWidth;
  return { x0: cx + (a - cx) * scale, x1: cx + (b - cx) * scale };
}

/** Centre of a lane at a given perspective scale. */
export function laneCenterAt(l: Layout, lane: number, scale: number): number {
  return l.vanishX + (laneCenter(l, lane) - l.vanishX) * scale;
}

/** Any x on the near plane, projected to `scale`. */
export const projectX = (l: Layout, x: number, scale: number): number =>
  l.vanishX + (x - l.vanishX) * scale;

/**
 * Which lane a screen x falls into. Hit-testing uses the near plane because that is
 * where the receptors are and where a finger actually lands.
 */
export function laneAt(l: Layout, x: number): number {
  if (x < l.fieldLeft || x > l.fieldLeft + l.fieldWidth) return -1;
  return clamp(Math.floor((x - l.fieldLeft) / l.laneWidth), 0, l.keyMode - 1);
}

/** Per-lane accent colours; the outer lanes read cooler, the inner lanes hotter. */
export function laneHue(lane: number, keyMode: number): number {
  const t = keyMode <= 1 ? 0.5 : lane / (keyMode - 1);
  // 188° (cyan) -> 320° (magenta), mirrored around the centre
  const folded = 1 - Math.abs(t - 0.5) * 2;
  return 188 + folded * 132;
}

export function isSpecialLane(lane: number, keyMode: number): boolean {
  // The "index finger" lanes get a brighter treatment, matching mania conventions.
  const half = keyMode / 2;
  return lane === half - 1 || lane === half;
}
