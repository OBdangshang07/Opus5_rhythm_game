/**
 * Keyboard / touch input.
 *
 * The critical detail is `event.timeStamp`: it is sampled by the browser when the OS
 * delivered the event, in the same timebase as performance.now(). Using it instead of
 * "now" removes up to a full frame (16 ms) of quantisation error from every judgement —
 * more than the entire PERFECT window.
 */
export interface LaneEvent {
  lane: number;
  down: boolean;
  /** performance.now()-based timestamp of the physical event */
  perfTime: number;
}

export class InputManager {
  private keyToLane = new Map<string, number>();
  private readonly heldKeys = new Set<string>();
  /** lane -> number of physical sources currently holding it (key + touches) */
  private readonly holdCount: number[];
  readonly pressed: boolean[];

  onLane: ((e: LaneEvent) => void) | null = null;
  onPause: (() => void) | null = null;
  onRestart: (() => void) | null = null;
  onSkip: (() => void) | null = null;

  private attached = false;
  private readonly activeTouches = new Map<number, number>();
  private touchTarget: HTMLElement | null = null;
  private laneAtX: ((clientX: number) => number) | null = null;

  constructor(
    private keyMode: number,
    keybinds: readonly string[],
  ) {
    this.pressed = new Array(keyMode).fill(false);
    this.holdCount = new Array(keyMode).fill(0);
    this.setKeybinds(keybinds);
  }

  setKeybinds(keys: readonly string[]): void {
    this.keyToLane.clear();
    for (let i = 0; i < Math.min(this.keyMode, keys.length); i++) {
      this.keyToLane.set(normalizeKey(keys[i]), i);
    }
  }

  attach(touchTarget?: HTMLElement, laneAtX?: (clientX: number) => number): void {
    if (this.attached) return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp, { passive: false });
    window.addEventListener('blur', this.releaseAll);
    if (touchTarget && laneAtX) {
      this.touchTarget = touchTarget;
      this.laneAtX = laneAtX;
      touchTarget.addEventListener('pointerdown', this.onPointerDown);
      touchTarget.addEventListener('pointermove', this.onPointerMove);
      touchTarget.addEventListener('pointerup', this.onPointerUp);
      touchTarget.addEventListener('pointercancel', this.onPointerUp);
      touchTarget.style.touchAction = 'none';
    }
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.releaseAll);
    const t = this.touchTarget;
    if (t) {
      t.removeEventListener('pointerdown', this.onPointerDown);
      t.removeEventListener('pointermove', this.onPointerMove);
      t.removeEventListener('pointerup', this.onPointerUp);
      t.removeEventListener('pointercancel', this.onPointerUp);
    }
    this.touchTarget = null;
    this.laneAtX = null;
    this.releaseAll();
  }

  private emit(lane: number, down: boolean, perfTime: number): void {
    if (lane < 0 || lane >= this.keyMode) return;
    if (down) {
      this.holdCount[lane]++;
      if (this.holdCount[lane] > 1) return; // already held by another source
      this.pressed[lane] = true;
    } else {
      this.holdCount[lane] = Math.max(0, this.holdCount[lane] - 1);
      if (this.holdCount[lane] > 0) return;
      this.pressed[lane] = false;
    }
    this.onLane?.({ lane, down, perfTime });
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = normalizeKey(e.key);

    if (key === 'escape') {
      e.preventDefault();
      this.onPause?.();
      return;
    }
    if (key === '`') {
      e.preventDefault();
      this.onRestart?.();
      return;
    }
    if (key === ' ') {
      const lane = this.keyToLane.get(key);
      if (lane === undefined) {
        e.preventDefault();
        this.onSkip?.();
        return;
      }
    }

    const lane = this.keyToLane.get(key);
    if (lane === undefined) return;
    e.preventDefault();
    if (e.repeat || this.heldKeys.has(key)) return;
    this.heldKeys.add(key);
    this.emit(lane, true, e.timeStamp || performance.now());
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const key = normalizeKey(e.key);
    const lane = this.keyToLane.get(key);
    if (lane === undefined) return;
    e.preventDefault();
    if (!this.heldKeys.delete(key)) return;
    this.emit(lane, false, e.timeStamp || performance.now());
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.laneAtX) return;
    const lane = this.laneAtX(e.clientX);
    if (lane < 0) return;
    e.preventDefault();
    this.touchTarget?.setPointerCapture?.(e.pointerId);
    this.activeTouches.set(e.pointerId, lane);
    this.emit(lane, true, e.timeStamp || performance.now());
  };

  /** Dragging across lanes presses the new lane and releases the old one — enables slides. */
  private onPointerMove = (e: PointerEvent): void => {
    if (!this.laneAtX || !this.activeTouches.has(e.pointerId)) return;
    const prev = this.activeTouches.get(e.pointerId)!;
    const lane = this.laneAtX(e.clientX);
    if (lane < 0 || lane === prev) return;
    const t = e.timeStamp || performance.now();
    this.emit(prev, false, t);
    this.activeTouches.set(e.pointerId, lane);
    this.emit(lane, true, t);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const lane = this.activeTouches.get(e.pointerId);
    if (lane === undefined) return;
    this.activeTouches.delete(e.pointerId);
    this.emit(lane, false, e.timeStamp || performance.now());
  };

  private releaseAll = (): void => {
    const t = performance.now();
    for (let lane = 0; lane < this.keyMode; lane++) {
      if (this.pressed[lane]) {
        this.holdCount[lane] = 1;
        this.emit(lane, false, t);
      }
      this.holdCount[lane] = 0;
    }
    this.heldKeys.clear();
    this.activeTouches.clear();
  };
}

export function normalizeKey(key: string): string {
  if (key === 'Spacebar') return ' ';
  return key.length === 1 ? key.toLowerCase() : key.toLowerCase();
}

export function describeKey(key: string): string {
  if (key === ' ') return 'Space';
  if (key === ';') return ';';
  return key.toUpperCase();
}
