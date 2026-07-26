/**
 * Replay format.
 *
 * Events are stored as a flat number array — triples of
 *   [ t×10 (tenths of a ms, integer), lane, down ? 1 : 0 ]
 * which keeps a 10 000-input replay under ~90 KB of JSON while preserving 0.1 ms
 * resolution. Playback re-feeds the exact timestamps into the same judging code path
 * the live game uses, so a replay reproduces the original score bit-for-bit rather
 * than being a recording of the visuals.
 */

export interface InputEventLike {
  lane: number;
  down: boolean;
  /** song time in ms */
  t: number;
}

export class ReplayRecorder {
  private readonly data: number[] = [];

  record(lane: number, down: boolean, t: number): void {
    this.data.push(Math.round(t * 10), lane, down ? 1 : 0);
  }

  get length(): number {
    return this.data.length / 3;
  }

  encode(): number[] {
    return this.data.slice();
  }

  clear(): void {
    this.data.length = 0;
  }
}

export class ReplayPlayer {
  private cursor = 0;

  constructor(private readonly data: readonly number[]) {}

  get total(): number {
    return Math.floor(this.data.length / 3);
  }

  get finished(): boolean {
    return this.cursor >= this.data.length;
  }

  reset(): void {
    this.cursor = 0;
  }

  /** All events with t <= `upto`, in order. Called once per frame. */
  drain(upto: number): InputEventLike[] {
    const out: InputEventLike[] = [];
    while (this.cursor + 2 < this.data.length) {
      const t = this.data[this.cursor] / 10;
      if (t > upto) break;
      out.push({ t, lane: this.data[this.cursor + 1], down: this.data[this.cursor + 2] === 1 });
      this.cursor += 3;
    }
    return out;
  }

  /** Rewind so the next drain() starts from `time` — used when scrubbing a replay. */
  seek(time: number): void {
    this.cursor = 0;
    while (this.cursor + 2 < this.data.length && this.data[this.cursor] / 10 < time) this.cursor += 3;
  }

  /** Which lanes are held at `time`; drives the ghost key indicators. */
  pressedAt(time: number, keyMode: number): boolean[] {
    const state = new Array<boolean>(keyMode).fill(false);
    for (let i = 0; i + 2 < this.data.length; i += 3) {
      if (this.data[i] / 10 > time) break;
      const lane = this.data[i + 1];
      if (lane < keyMode) state[lane] = this.data[i + 2] === 1;
    }
    return state;
  }

  eventsInRange(from: number, to: number): InputEventLike[] {
    const out: InputEventLike[] = [];
    for (let i = 0; i + 2 < this.data.length; i += 3) {
      const t = this.data[i] / 10;
      if (t < from) continue;
      if (t > to) break;
      out.push({ t, lane: this.data[i + 1], down: this.data[i + 2] === 1 });
    }
    return out;
  }
}
