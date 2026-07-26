import { AudioClock, type AudioEngine } from '../audio/AudioEngine';
import {
  clamp,
  judgementCount,
  toRuntimeNote,
  type Chart,
  type Judgement,
  type JudgementCounts,
  type KeyMode,
  type NoteType,
  type PlayerConfig,
  type RuntimeNote,
} from '../types';
import { gradeFor, scaleWindows, TAIL_SCALE, windowsFor, type WindowSet } from './Judge';
import { applyMods, modKeyOf, rateOf, type ModId } from './Mods';
import { ReplayPlayer, ReplayRecorder } from './Replay';
import { Scoring, type Rank } from './Scoring';

export type GameState = 'idle' | 'ready' | 'running' | 'paused' | 'finished';

export interface HitFeedback {
  lane: number;
  /** slide destination, when relevant */
  toLane: number;
  judgement: Judgement;
  /** signed ms error; null when the note expired without input */
  error: number | null;
  part: 'head' | 'tail';
  noteType: NoteType;
  combo: number;
  /** judge time of the event */
  t: number;
}

export interface PlayResult {
  chartId: string;
  chartTitle: string;
  chartDifficulty: string;
  keyMode: KeyMode;
  od: number;
  score: number;
  accuracy: number;
  maxCombo: number;
  rank: Rank;
  counts: JudgementCounts;
  mods: ModId[];
  modKey: string;
  rate: number;
  timing: { mean: number; stdDev: number; unstableRate: number };
  samples: { error: number; t: number; judgement: Judgement }[];
  replay: number[];
  audioOffset: number;
  visualOffset: number;
  totalJudgements: number;
  durationMs: number;
}

export interface GameEngineOptions {
  chart: Chart;
  mods: ModId[];
  config: PlayerConfig;
  audio: AudioEngine;
  /** perfect-play demo mode */
  autoplay?: boolean;
  /** replay event stream; when present the engine ignores live input */
  replay?: readonly number[] | null;
  /** ms of run-up before the audio starts */
  leadInMs?: number;
}

const MAX_HOLD_LOOKBACK = 12_000;

/** Combo counts that trigger an escalating visual celebration. */
export const MILESTONES = new Set([50, 100, 200, 300, 500, 750, 1000, 1500, 2000]);

/**
 * The gameplay simulation.
 *
 * Deliberately free of rendering and of Vue: it owns the clock, the note state machine,
 * judgement and scoring, and exposes a queue of feedback events plus a note list for
 * whatever wants to draw it. Live play, autoplay and replay all drive the *same*
 * `pressLane` / `releaseLane` entry points, which is what makes replays exact.
 */
export class GameEngine {
  readonly chart: Chart;
  readonly keyMode: KeyMode;
  readonly mods: ModId[];
  readonly rate: number;
  readonly windows: WindowSet;
  readonly tailWindows: WindowSet;
  readonly notes: RuntimeNote[];
  readonly scoring: Scoring;
  readonly totalJudgements: number;
  readonly pressed: boolean[];
  readonly isReplay: boolean;
  readonly autoplay: boolean;

  state: GameState = 'idle';

  /** position inside the audio buffer, ms */
  songTime = 0;
  /** judgement timeline = songTime - audioOffset */
  time = 0;
  /** display timeline = time + visualOffset */
  renderTime = 0;

  /** feedback events produced since the last drain */
  readonly feedback: HitFeedback[] = [];
  /** combo milestones crossed since the last drain (50, 100, 200, 300, …) */
  readonly milestones: number[] = [];

  private readonly audio: AudioEngine;
  private readonly clock: AudioClock;
  private readonly config: PlayerConfig;
  private readonly lanes: RuntimeNote[][];
  private readonly laneCursor: number[];
  private readonly activeHolds: (RuntimeNote | null)[];
  private activeSlides: RuntimeNote[] = [];
  private missCursor = 0;
  /** ms at which the very last note ends */
  private readonly lastNoteEnd: number;
  /** ms at which play stops no matter what */
  private readonly endTime: number;
  private readonly recorder = new ReplayRecorder();
  private readonly replayPlayer: ReplayPlayer | null;
  private readonly leadInMs: number;
  private autoplayCursor = 0;
  private finishedAt: number | null = null;

  constructor(opts: GameEngineOptions) {
    this.chart = opts.chart;
    this.keyMode = opts.chart.keyMode;
    this.mods = [...opts.mods];
    this.rate = rateOf(this.mods);
    this.audio = opts.audio;
    this.config = opts.config;
    this.autoplay = !!opts.autoplay;
    this.isReplay = !!opts.replay?.length;
    this.replayPlayer = opts.replay?.length ? new ReplayPlayer(opts.replay) : null;
    this.leadInMs = opts.leadInMs ?? 1800;

    this.windows = windowsFor(opts.chart.od);
    this.tailWindows = scaleWindows(this.windows, TAIL_SCALE);

    const source = applyMods(opts.chart.notes, this.keyMode, this.mods)
      .slice()
      .sort((a, b) => a.t - b.t || a.lane - b.lane);
    this.notes = source.map(toRuntimeNote);
    this.totalJudgements = judgementCount(source);
    this.scoring = new Scoring(this.totalJudgements, this.mods);

    this.lanes = Array.from({ length: this.keyMode }, () => [] as RuntimeNote[]);
    for (const n of this.notes) this.lanes[n.lane]?.push(n);
    this.laneCursor = new Array(this.keyMode).fill(0);
    this.activeHolds = new Array(this.keyMode).fill(null);
    this.pressed = new Array(this.keyMode).fill(false);

    let last = 0;
    for (const n of this.notes) last = Math.max(last, n.t + n.d);
    this.lastNoteEnd = last;
    this.endTime = Math.max(last + 1200, opts.chart.duration ? opts.chart.duration - 120 : 0);

    this.clock = new AudioClock(this.audio);
    this.state = 'ready';
  }

  get modKey(): string {
    return modKeyOf(this.mods);
  }

  /** ms a note takes to travel from spawn to the judgement line, in chart time. */
  get travelMs(): number {
    return 1100 / clamp(this.config.scrollSpeed, 0.25, 6);
  }

  /** Beat phase 0..1 at the current display time — drives the judgement-line pulse. */
  get beatPhase(): number {
    const beat = 60_000 / Math.max(20, this.chart.bpm);
    const rel = this.renderTime - this.chart.offset;
    const phase = (rel % beat) / beat;
    return phase < 0 ? phase + 1 : phase;
  }

  get beatIndex(): number {
    const beat = 60_000 / Math.max(20, this.chart.bpm);
    return Math.floor((this.renderTime - this.chart.offset) / beat);
  }

  /* --------------------------------- transport -------------------------------- */

  /** `whenCtx` (an AudioContext timestamp) lets two clients start on the same instant. */
  start(whenCtx?: number): void {
    if (this.state === 'running') return;
    this.audio.setRate(this.rate);
    // Lead-in is expressed in *song* time, so dividing by the rate keeps the run-up the
    // same length on screen at 0.5x and 2x — and makes -leadInMs the exact seed below.
    const startAt = whenCtx ?? this.audio.ctx.currentTime + this.leadInMs / this.rate / 1000;
    this.audio.play(0, this.rate, startAt);
    this.clock.reset(-this.leadInMs);
    this.state = 'running';
    this.update();
  }

  pause(): void {
    if (this.state !== 'running') return;
    // Releasing everything means a hold you were pressing breaks — pausing is not a free out.
    for (let lane = 0; lane < this.keyMode; lane++) {
      if (this.activeHolds[lane]) this.releaseLane(lane, this.time);
      this.pressed[lane] = false;
    }
    this.audio.pause();
    this.state = 'paused';
  }

  /** Resumes with a 2 s run-in so the player can re-sync. */
  resume(): void {
    if (this.state !== 'paused') return;
    const from = Math.max(0, this.audio.positionMs());
    this.audio.play(from, this.rate, this.audio.ctx.currentTime + 2);
    this.clock.reset(from - 2000 * this.rate);
    this.state = 'running';
  }

  abort(): void {
    this.audio.stop();
    this.state = 'finished';
  }

  /** Jump the display + judgement clock; used by replay scrubbing. */
  seek(songTimeMs: number): void {
    this.audio.seek(songTimeMs);
    this.clock.reset(songTimeMs);
    this.replayPlayer?.seek(songTimeMs - this.config.audioOffset);
  }

  /* ------------------------------- the main step ------------------------------- */

  /** Call once per animation frame. */
  update(): void {
    if (this.state !== 'running') {
      this.songTime = this.audio.positionMs();
      this.time = this.songTime - this.config.audioOffset;
      this.renderTime = this.time + this.config.visualOffset;
      return;
    }

    this.songTime = this.clock.update();
    this.time = this.songTime - this.config.audioOffset;
    this.renderTime = this.time + this.config.visualOffset;

    if (this.replayPlayer) {
      for (const e of this.replayPlayer.drain(this.time)) {
        if (e.down) this.pressLane(e.lane, e.t, false);
        else this.releaseLane(e.lane, e.t, false);
        this.pressed[e.lane] = e.down;
      }
    } else if (this.autoplay) {
      this.stepAutoplay();
    }

    this.scanMissedHeads();
    this.scanTails();

    const everythingResolved = this.scoring.judged >= this.totalJudgements;
    if (everythingResolved && this.time > this.lastNoteEnd + 600) this.finish();
    else if (this.songTime >= this.endTime) this.finish();
    else if (!this.audio.isPlaying && this.songTime > 100) this.finish();
  }

  private finish(): void {
    if (this.state === 'finished') return;
    // Anything still unresolved counts as a miss so the totals always add up.
    for (const n of this.notes) {
      if (!n.headJudged) this.judgeHead(n, 'miss', null);
      if (n.type !== 'tap' && !n.tailJudged) this.judgeTail(n, 'miss', null);
    }
    this.state = 'finished';
    this.finishedAt = this.time;
    this.audio.stop();
  }

  get finishedTime(): number | null {
    return this.finishedAt;
  }

  /* -------------------------------- judgement -------------------------------- */

  private judgeHead(note: RuntimeNote, judgement: Judgement, error: number | null): void {
    if (note.headJudged) return;
    note.headJudged = true;
    note.headJudgement = judgement;
    note.headError = error;
    this.scoring.register(judgement, error, note.t);
    this.pushFeedback(note, judgement, error, 'head');
    if (note.type === 'tap') note.resolved = true;
  }

  private judgeTail(note: RuntimeNote, judgement: Judgement, error: number | null): void {
    if (note.tailJudged || note.type === 'tap') return;
    note.tailJudged = true;
    note.tailJudgement = judgement;
    note.tailError = error;
    note.holding = false;
    note.sliding = false;
    note.resolved = true;
    this.scoring.register(judgement, error, note.t + note.d);
    this.pushFeedback(note, judgement, error, 'tail');
  }

  private pushFeedback(note: RuntimeNote, judgement: Judgement, error: number | null, part: 'head' | 'tail'): void {
    this.feedback.push({
      lane: part === 'tail' && note.type === 'slide' ? note.toLane : note.lane,
      toLane: note.toLane,
      judgement,
      error,
      part,
      noteType: note.type,
      combo: this.scoring.combo,
      t: this.time,
    });
    if (judgement !== 'miss' && MILESTONES.has(this.scoring.combo)) this.milestones.push(this.scoring.combo);
  }

  /** Notes whose press window has fully elapsed without any input. */
  private scanMissedHeads(): void {
    const deadline = this.time - this.windows.bad;
    while (this.missCursor < this.notes.length && this.notes[this.missCursor].t < deadline) {
      const n = this.notes[this.missCursor];
      if (!n.headJudged) {
        this.judgeHead(n, 'miss', null);
        // A head you never pressed cannot have a tail either.
        if (n.type !== 'tap' && !n.tailJudged) this.judgeTail(n, 'miss', null);
      }
      this.missCursor++;
    }
  }

  private scanTails(): void {
    for (let lane = 0; lane < this.keyMode; lane++) {
      const hold = this.activeHolds[lane];
      if (!hold) continue;
      const target = hold.t + hold.d;
      if (this.time > target + this.tailWindows.bad) {
        // Held all the way through (or past the end) — credited, but not a PERFECT release.
        this.judgeTail(hold, 'great', this.time - target);
        this.activeHolds[lane] = null;
      }
    }
    if (this.activeSlides.length) {
      const still: RuntimeNote[] = [];
      for (const s of this.activeSlides) {
        if (this.time > s.t + s.d + this.tailWindows.bad) this.judgeTail(s, 'miss', null);
        else still.push(s);
      }
      this.activeSlides = still;
    }
  }

  /* ---------------------------------- input ---------------------------------- */

  /** Feed a physical key/touch press. `perfTime` is a performance.now() timestamp. */
  inputDown(lane: number, perfTime: number): void {
    if (this.state !== 'running' || this.isReplay) return;
    this.pressed[lane] = true;
    this.pressLane(lane, this.clock.timeAtPerf(perfTime) - this.config.audioOffset, true);
  }

  inputUp(lane: number, perfTime: number): void {
    if (this.state !== 'running' || this.isReplay) return;
    this.pressed[lane] = false;
    this.releaseLane(lane, this.clock.timeAtPerf(perfTime) - this.config.audioOffset, true);
  }

  private pressLane(lane: number, jt: number, record: boolean): void {
    if (record) this.recorder.record(lane, true, jt);
    if (this.config.volume.hitsound > 0) this.audio.hitsound('tap');

    // A press in this lane can belong to two different things: the destination of a slide
    // that is currently in flight, or the head of a note starting here. Both are scored,
    // and the press goes to whichever it is closer to in time — otherwise a chart with a
    // tap in a slide's destination lane would be literally unplayable, because one press
    // would always be eaten by the slide.

    // Candidate 1 — a slide awaiting this destination lane.
    let slideIndex = -1;
    let slideErr = Infinity;
    for (let i = 0; i < this.activeSlides.length; i++) {
      const s = this.activeSlides[i];
      if (s.toLane !== lane) continue;
      const target = s.t + s.d;
      if (jt < s.t - this.windows.good || jt > target + this.tailWindows.bad) continue;
      const err = Math.abs(jt - target);
      if (err < slideErr) {
        slideErr = err;
        slideIndex = i;
      }
    }

    // Candidate 2 — the nearest unjudged head in this lane, inside the BAD window.
    const list = this.lanes[lane];
    let best: RuntimeNote | null = null;
    let bestErr = Infinity;
    if (list) {
      let cursor = this.laneCursor[lane];
      while (cursor < list.length && (list[cursor].headJudged || list[cursor].t < jt - this.windows.bad)) cursor++;
      this.laneCursor[lane] = cursor;

      for (let i = cursor; i < list.length; i++) {
        const n = list[i];
        if (n.t > jt + this.windows.bad) break;
        if (n.headJudged) continue;
        const err = Math.abs(n.t - jt);
        if (err < bestErr) {
          bestErr = err;
          best = n;
        }
      }
    }

    if (slideIndex >= 0 && (!best || slideErr <= bestErr)) {
      const s = this.activeSlides[slideIndex];
      const target = s.t + s.d;
      const err = jt - target;
      this.judgeTail(s, gradeFor(Math.abs(err), this.tailWindows) ?? 'bad', err);
      this.activeSlides.splice(slideIndex, 1);
      return;
    }

    if (!best) return; // stray press: no penalty, just a lane flash

    const err = jt - best.t;
    const grade = gradeFor(Math.abs(err), this.windows);
    if (!grade) return;

    // One lane, one finger: starting a new note here means whatever was being held in this
    // lane has just been let go, so resolve it at this instant. Charts routinely place a
    // hold's tail on the same tick as the next head in the same lane; without this the old
    // hold would be silently orphaned and only force-missed when the song ends.
    // (Deliberately not done for slide completions above — those legitimately overlap.)
    if (this.activeHolds[lane]) this.releaseLane(lane, jt, false);

    this.judgeHead(best, grade, err);
    if (best.type === 'hold') {
      best.holding = true;
      this.activeHolds[lane] = best;
    } else if (best.type === 'slide') {
      best.sliding = true;
      this.activeSlides.push(best);
    }
  }

  private releaseLane(lane: number, jt: number, record = true): void {
    if (record) this.recorder.record(lane, false, jt);
    const hold = this.activeHolds[lane];
    if (!hold) return;
    this.activeHolds[lane] = null;
    const target = hold.t + hold.d;

    if (jt < target - this.tailWindows.bad) {
      // Let go too early — the whole tail is a MISS and the combo dies.
      hold.broken = true;
      this.judgeTail(hold, 'miss', jt - target);
      this.audio.hitsound('miss');
      return;
    }
    const err = jt - target;
    this.judgeTail(hold, gradeFor(Math.abs(err), this.tailWindows) ?? 'bad', err);
  }

  /** Perfect-play driver: presses on the beat, releases exactly at the tail. */
  private stepAutoplay(): void {
    while (this.autoplayCursor < this.notes.length && this.notes[this.autoplayCursor].t <= this.time) {
      const n = this.notes[this.autoplayCursor];
      if (!n.headJudged) {
        this.pressed[n.lane] = true;
        this.pressLane(n.lane, n.t, false);
      }
      this.autoplayCursor++;
    }
    for (let lane = 0; lane < this.keyMode; lane++) {
      const hold = this.activeHolds[lane];
      if (hold && this.time >= hold.t + hold.d) {
        this.pressed[lane] = false;
        this.releaseLane(lane, hold.t + hold.d, false);
      } else if (!hold && this.pressed[lane]) {
        // Drop the visual key-press shortly after a tap.
        this.pressed[lane] = false;
      }
    }
    for (const s of [...this.activeSlides]) {
      if (this.time >= s.t + s.d) {
        this.pressLane(s.toLane, s.t + s.d, false);
        this.pressed[s.toLane] = true;
      }
    }
  }

  /* --------------------------------- rendering -------------------------------- */

  /**
   * Visit every note that could be on screen. Binary-searches the start point and walks
   * back far enough to catch long holds that began before the window.
   */
  forEachVisible(from: number, to: number, visit: (n: RuntimeNote) => void): void {
    const notes = this.notes;
    let lo = 0;
    let hi = notes.length;
    const searchFrom = from - MAX_HOLD_LOOKBACK;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].t < searchFrom) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < notes.length; i++) {
      const n = notes[i];
      if (n.t > to) break;
      if (n.t + n.d < from) continue;
      visit(n);
    }
  }

  /** Lanes currently held, for the replay ghost overlay. */
  ghostPressed(): boolean[] {
    return this.pressed;
  }

  /** True when a hold note in this lane is actively being pressed (drives particle jets). */
  isHoldingLane(lane: number): boolean {
    return this.activeHolds[lane] !== null;
  }

  /* ---------------------------------- result ---------------------------------- */

  result(): PlayResult {
    return {
      chartId: this.chart.id,
      chartTitle: this.chart.title,
      chartDifficulty: this.chart.difficulty,
      keyMode: this.keyMode,
      od: this.chart.od,
      score: this.scoring.score,
      accuracy: this.scoring.projectedAccuracy,
      maxCombo: this.scoring.maxCombo,
      rank: this.scoring.rank,
      counts: { ...this.scoring.counts },
      mods: [...this.mods],
      modKey: this.modKey,
      rate: this.rate,
      timing: this.scoring.timingStats(),
      samples: this.scoring.samples.slice(),
      replay: this.isReplay ? [] : this.recorder.encode(),
      audioOffset: this.config.audioOffset,
      visualOffset: this.config.visualOffset,
      totalJudgements: this.totalJudgements,
      durationMs: this.chart.duration,
    };
  }

  drainFeedback(): HitFeedback[] {
    if (!this.feedback.length) return [];
    return this.feedback.splice(0, this.feedback.length);
  }

  drainMilestones(): number[] {
    if (!this.milestones.length) return [];
    return this.milestones.splice(0, this.milestones.length);
  }
}
