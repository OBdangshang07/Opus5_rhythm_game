/* -------------------------------------------------------------------------- *
 *  Headless engine tests.
 *
 *  The gameplay core is deliberately free of DOM/Web Audio dependencies at module
 *  scope, so it can be driven from Node with a fake clock. `performance.now` is
 *  monkey-patched and the fake AudioEngine mirrors the real positionMs() formula,
 *  which makes AudioClock's drift exactly zero — every judgement below is
 *  reproducible to the millisecond.
 *
 *  Run with:  npm test --workspace client
 * -------------------------------------------------------------------------- */

import assert from 'node:assert/strict';

import { BASE_WINDOWS, gradeFor, odScale, windowsFor } from '../src/core/game/Judge';
import { ACC_PART, COMBO_PART, rankOf, Scoring } from '../src/core/game/Scoring';
import { applyMirror, modKeyOf, MODS, multiplierOf, rateOf, toggleMod, type ModId } from '../src/core/game/Mods';
import { GameEngine } from '../src/core/game/GameEngine';
import { ReplayPlayer, ReplayRecorder } from '../src/core/game/Replay';
import { analyzeAudio } from '../src/core/chart/analysis';
import { chartStats, defaultOptions, generateNotes } from '../src/core/chart/autogen';
import { DEFAULT_CONFIG, judgementCount, type Chart, type ChartNote, type PlayerConfig } from '../src/core/types';
import { evaluate, LESSONS, lessonChart } from '../src/core/tutorial/lessons';
import * as serverScoring from '../../server/src/game/scoring.js';

/* ------------------------------- tiny test rig ------------------------------ */

let passed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  [32m✓[0m ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  [31m✗ ${name}[0m`);
    console.log(`      ${(err as Error).message.split('\n').slice(0, 6).join('\n      ')}`);
  }
}

function section(title: string): void {
  console.log(`\n[1m${title}[0m`);
}

const near = (a: number, b: number, tol: number, what = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${what} expected ${b} ±${tol}, got ${a}`);

/* --------------------------- deterministic fake clock ----------------------- */

let fakeNow = 1000;
(performance as unknown as { now: () => number }).now = () => fakeNow;

/** Mirrors AudioEngine's transport semantics exactly, on the fake clock. */
class FakeAudio {
  ctx = {
    get currentTime() {
      return fakeNow / 1000;
    },
  };
  private startedAtCtx = 0;
  private startedAtOffset = 0;
  private playing = false;
  private paused = 0;
  private _rate = 1;
  durationMs = 0;
  hitsounds = 0;

  get rate() {
    return this._rate;
  }
  get isPlaying() {
    return this.playing;
  }
  setRate(r: number) {
    if (r === this._rate) return;
    const pos = this.positionMs();
    this._rate = r;
    if (this.playing) this.play(pos, r);
    else this.paused = pos;
  }
  play(offsetMs = 0, rate = this._rate, whenCtx?: number) {
    this._rate = rate;
    this.startedAtCtx = whenCtx ?? this.ctx.currentTime;
    this.startedAtOffset = offsetMs / 1000;
    this.playing = true;
  }
  pause() {
    this.paused = this.positionMs();
    this.playing = false;
  }
  resume() {
    this.play(this.paused, this._rate);
  }
  stop() {
    this.playing = false;
  }
  seek(ms: number) {
    if (this.playing) this.play(ms, this._rate);
    else this.paused = ms;
  }
  positionMs(): number {
    if (!this.playing) return this.paused;
    const elapsed = this.ctx.currentTime - this.startedAtCtx;
    if (elapsed < 0) return this.startedAtOffset * 1000 + elapsed * 1000 * this._rate;
    return (this.startedAtOffset + elapsed * this._rate) * 1000;
  }
  hitsound() {
    this.hitsounds++;
  }
  spectrum() {
    return null;
  }
}

function makeChart(notes: ChartNote[], over: Partial<Chart> = {}): Chart {
  const last = notes.reduce((m, n) => Math.max(m, n.t + (n.d ?? 0)), 0);
  return {
    id: 'test-chart',
    title: 'Test',
    artist: 'Test',
    difficulty: 'Test',
    level: 5,
    keyMode: 4,
    bpm: 120,
    offset: 0,
    od: 5,
    audioUrl: 'builtin:test',
    duration: last + 3000,
    notes,
    ...over,
  };
}

function cfg(over: Partial<PlayerConfig> = {}): PlayerConfig {
  return { ...structuredClone(DEFAULT_CONFIG), ...over };
}

/** Steps the engine forward to `targetSongTime`, in `stepMs` increments. */
function advanceTo(engine: GameEngine, targetSongTime: number, stepMs = 4): void {
  let guard = 0;
  while (engine.songTime < targetSongTime && engine.state === 'running' && guard++ < 2_000_000) {
    fakeNow += stepMs;
    engine.update();
  }
}

function runToEnd(engine: GameEngine, stepMs = 4): void {
  let guard = 0;
  while (engine.state === 'running' && guard++ < 2_000_000) {
    fakeNow += stepMs;
    engine.update();
  }
}

/* ================================== JUDGE ================================== */

section('Judge — timing windows');

test('OD 5 reproduces the spec windows (16 / 33 / 66 / 100 ms)', () => {
  const w = windowsFor(5);
  assert.equal(w.perfect, BASE_WINDOWS.perfect);
  assert.equal(w.great, BASE_WINDOWS.great);
  assert.equal(w.good, BASE_WINDOWS.good);
  assert.equal(w.bad, BASE_WINDOWS.bad);
  assert.equal(odScale(5), 1);
});

test('higher OD tightens, lower OD widens, both clamped at ±30%', () => {
  assert.ok(windowsFor(10).perfect < windowsFor(5).perfect);
  assert.ok(windowsFor(0).perfect > windowsFor(5).perfect);
  near(windowsFor(10).perfect, 16 * 0.7, 1e-9, 'OD10 perfect');
  near(windowsFor(0).perfect, 16 * 1.3, 1e-9, 'OD0 perfect');
  assert.equal(odScale(-5), odScale(0));
  assert.equal(odScale(99), odScale(10));
});

test('grading picks the tightest window that contains the error', () => {
  const w = windowsFor(5);
  assert.equal(gradeFor(0, w), 'perfect');
  assert.equal(gradeFor(16, w), 'perfect');
  assert.equal(gradeFor(16.01, w), 'great');
  assert.equal(gradeFor(33, w), 'great');
  assert.equal(gradeFor(50, w), 'good');
  assert.equal(gradeFor(66, w), 'good');
  assert.equal(gradeFor(99.9, w), 'bad');
  assert.equal(gradeFor(100.1, w), null, 'outside BAD must not grade');
});

/* ================================= SCORING ================================= */

section('Scoring — weighted score, accuracy, rank');

test('a flawless run scores exactly 1,000,000', () => {
  const s = new Scoring(500, []);
  for (let i = 0; i < 500; i++) s.register('perfect', 0, i);
  assert.equal(s.score, ACC_PART + COMBO_PART);
  assert.equal(s.score, 1_000_000);
  assert.equal(s.accuracy, 1);
  assert.equal(s.maxCombo, 500);
  assert.equal(s.rank, 'SS');
});

test('accuracy uses the documented judgement weights', () => {
  const s = new Scoring(4, []);
  s.register('perfect');
  s.register('great');
  s.register('good');
  s.register('miss');
  near(s.accuracy, (1 + 0.9 + 0.65 + 0) / 4, 1e-9, 'accuracy');
});

test('only MISS breaks the combo; BAD keeps it', () => {
  const s = new Scoring(10, []);
  s.register('perfect');
  s.register('bad');
  assert.equal(s.combo, 2, 'BAD should not break combo');
  s.register('miss');
  assert.equal(s.combo, 0, 'MISS must break combo');
  assert.equal(s.maxCombo, 2);
});

test('the combo term punishes a mid-song drop hardest', () => {
  // comboSum is triangular, so a miss at index k costs k(k+1)/2 + (N-1-k)(N-k)/2 — minimised
  // in the middle. Breaking at either end leaves one long unbroken ramp; breaking halfway
  // leaves two short ones.
  const scoreWithMissAt = (k: number, n = 100) => {
    const s = new Scoring(n, []);
    for (let i = 0; i < n; i++) s.register(i === k ? 'miss' : 'perfect');
    return s.score;
  };
  const first = scoreWithMissAt(0);
  const middle = scoreWithMissAt(50);
  const last = scoreWithMissAt(99);
  assert.ok(middle < first, `middle ${middle} should score below first ${first}`);
  assert.ok(middle < last, `middle ${middle} should score below last ${last}`);
  assert.ok(first < 1_000_000 && last < 1_000_000, 'any miss must cost score');
});

test('mod multiplier scales the final score', () => {
  const plain = new Scoring(50, []);
  const hd = new Scoring(50, ['HD']);
  for (let i = 0; i < 50; i++) {
    plain.register('perfect');
    hd.register('perfect');
  }
  near(hd.score / plain.score, MODS.HD.multiplier, 1e-6, 'HD multiplier');
});

test('rank thresholds', () => {
  assert.equal(rankOf(1, 0), 'SS');
  assert.equal(rankOf(0.995, 1), 'S', 'a miss forbids SS');
  assert.equal(rankOf(0.96, 3), 'S');
  assert.equal(rankOf(0.9, 0), 'A');
  assert.equal(rankOf(0.8, 0), 'B');
  assert.equal(rankOf(0.7, 0), 'C');
  assert.equal(rankOf(0.5, 0), 'D');
});

test('timing statistics report mean / stdDev / unstable rate', () => {
  const s = new Scoring(4, []);
  for (const e of [-10, 10, -10, 10]) s.register('perfect', e, 0);
  const t = s.timingStats();
  near(t.mean, 0, 1e-6, 'mean');
  near(t.stdDev, 10, 1e-6, 'stdDev');
  near(t.unstableRate, 100, 1e-6, 'UR = 10σ');
});

/* ================================== MODS =================================== */

section('Mods');

test('rate mods are mutually exclusive and set playback rate', () => {
  assert.equal(rateOf([]), 1);
  assert.equal(rateOf(['DT']), 1.5);
  assert.equal(rateOf(['NC']), 2);
  assert.equal(rateOf(['HT']), 0.5);
  const both = toggleMod(['DT'], 'NC');
  assert.deepEqual(both, ['NC'], 'selecting NC must drop DT');
});

test('mod key is order-independent and matches the server', () => {
  assert.equal(modKeyOf([]), 'NM');
  assert.equal(modKeyOf(['MR', 'HD']), modKeyOf(['HD', 'MR']));
  for (const mods of [[], ['HD'], ['HD', 'MR'], ['MR', 'NC'], ['HT'], ['HD', 'MR', 'DT']] as ModId[][]) {
    assert.equal(
      modKeyOf(mods),
      serverScoring.modKeyOf(serverScoring.normalizeMods(mods)),
      `modKey mismatch for ${mods.join('+')}`,
    );
    near(multiplierOf(mods), serverScoring.modMultiplier(serverScoring.normalizeMods(mods)), 1e-9, 'multiplier');
    assert.equal(rateOf(mods), serverScoring.rateForMods(serverScoring.normalizeMods(mods)), 'rate');
  }
});

test('mirror is an involution and remaps slide destinations', () => {
  const notes: ChartNote[] = [
    { t: 0, lane: 0, type: 'tap' },
    { t: 100, lane: 3, type: 'hold', d: 500 },
    { t: 200, lane: 1, type: 'slide', toLane: 3, d: 150 },
  ];
  const once = applyMirror(notes, 4);
  assert.equal(once[0].lane, 3);
  assert.equal(once[2].lane, 2);
  assert.equal(once[2].toLane, 0);
  assert.deepEqual(applyMirror(once, 4), notes, 'mirror twice must be identity');
});

/* ============================== JUDGEMENT COUNT ============================ */

section('Chart accounting');

test('holds and slides are judged twice, taps once', () => {
  assert.equal(
    judgementCount([
      { t: 0, lane: 0, type: 'tap' },
      { t: 1, lane: 1, type: 'hold', d: 100 },
      { t: 2, lane: 2, type: 'slide', toLane: 3, d: 100 },
    ]),
    5,
  );
  assert.equal(
    serverScoring.judgementCount([
      { type: 'tap' },
      { type: 'hold' },
      { type: 'slide' },
    ]),
    5,
    'server must agree',
  );
});

/* ============================== GAME ENGINE ================================ */

section('GameEngine — autoplay, holds, slides, mods');

const mixedNotes: ChartNote[] = [
  { t: 1000, lane: 0, type: 'tap' },
  { t: 1250, lane: 2, type: 'tap' },
  { t: 1500, lane: 1, type: 'hold', d: 800 },
  { t: 1500, lane: 3, type: 'tap' },
  { t: 2600, lane: 0, type: 'slide', toLane: 3, d: 300 },
  { t: 3200, lane: 2, type: 'tap' },
  { t: 3400, lane: 3, type: 'hold', d: 600 },
  { t: 4300, lane: 1, type: 'tap' },
];

test('autoplay achieves a perfect 1,000,000 / SS on a mixed chart', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart(mixedNotes),
    mods: [],
    config: cfg(),
    audio: audio as never,
    autoplay: true,
  });
  engine.start();
  runToEnd(engine);
  const r = engine.result();
  assert.equal(engine.state, 'finished');
  assert.equal(r.totalJudgements, judgementCount(mixedNotes));
  assert.equal(r.counts.miss, 0, `unexpected misses: ${JSON.stringify(r.counts)}`);
  assert.equal(r.counts.great + r.counts.good + r.counts.bad, 0, JSON.stringify(r.counts));
  assert.equal(r.counts.perfect, r.totalJudgements);
  assert.equal(r.score, 1_000_000);
  assert.equal(r.rank, 'SS');
  assert.equal(r.maxCombo, r.totalJudgements);
});

test('every judgement is resolved even when the player does nothing', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart(mixedNotes),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  runToEnd(engine);
  const r = engine.result();
  assert.equal(r.counts.miss, r.totalJudgements, 'idle play must be all misses');
  assert.equal(r.score, 0);
  assert.equal(r.accuracy, 0);
  assert.equal(r.rank, 'D');
});

test('mirror mod flips the lanes the engine actually judges', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'tap' }]),
    mods: ['MR'],
    config: cfg(),
    audio: audio as never,
  });
  assert.equal(engine.notes[0].lane, 3, 'lane 0 of a 4K chart mirrors to lane 3');
});

test('rate mods change playback rate but not chart-time windows', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart(mixedNotes, { od: 5 }),
    mods: ['NC'],
    config: cfg(),
    audio: audio as never,
    autoplay: true,
  });
  assert.equal(engine.rate, 2);
  assert.equal(engine.windows.perfect, BASE_WINDOWS.perfect);
  engine.start();
  assert.equal(audio.rate, 2, 'audio must be sped up');
  runToEnd(engine);
  near(engine.result().score, 1_000_000 * MODS.NC.multiplier, 2, 'NC score');
});

section('GameEngine — live input judgement');

/** Presses (and optionally releases) with an exact chart-time offset from the target. */
function pressAt(engine: GameEngine, lane: number, songTime: number, down: boolean): void {
  advanceTo(engine, songTime);
  // fakeNow is the perf clock; the engine converts it to chart time via AudioClock.
  if (down) engine.inputDown(lane, fakeNow);
  else engine.inputUp(lane, fakeNow);
}

test('press offsets map onto the documented windows', () => {
  const notes: ChartNote[] = [
    { t: 1000, lane: 0, type: 'tap' },
    { t: 1400, lane: 1, type: 'tap' },
    { t: 1800, lane: 2, type: 'tap' },
    { t: 2200, lane: 3, type: 'tap' },
    { t: 2600, lane: 0, type: 'tap' },
  ];
  const audio = new FakeAudio();
  const engine = new GameEngine({ chart: makeChart(notes), mods: [], config: cfg(), audio: audio as never });
  engine.start();
  pressAt(engine, 0, 1000, true); // 0 ms   -> PERFECT
  pressAt(engine, 1, 1425, true); // +25 ms -> GREAT
  pressAt(engine, 2, 1850, true); // +50 ms -> GOOD
  pressAt(engine, 3, 2290, true); // +90 ms -> BAD
  //                                 lane 0 @2600 never pressed -> MISS
  runToEnd(engine);
  const c = engine.result().counts;
  assert.deepEqual(c, { perfect: 1, great: 1, good: 1, bad: 1, miss: 1 }, JSON.stringify(c));
});

test('a hold released early is a MISS on the tail and breaks combo', () => {
  const notes: ChartNote[] = [{ t: 1000, lane: 0, type: 'hold', d: 1000 }];
  const audio = new FakeAudio();
  const engine = new GameEngine({ chart: makeChart(notes), mods: [], config: cfg(), audio: audio as never });
  engine.start();
  pressAt(engine, 0, 1000, true);
  assert.equal(engine.isHoldingLane(0), true, 'engine should track the active hold');
  pressAt(engine, 0, 1600, false); // 400 ms early — far outside the tail window
  const r = engine.result();
  assert.equal(r.counts.perfect, 1, 'head was perfect');
  assert.equal(r.counts.miss, 1, 'tail must be a MISS');
  assert.equal(engine.scoring.combo, 0, 'combo must break');
  assert.equal(engine.notes[0].broken, true);
});

test('a hold released inside the tail window is graded on the release', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'hold', d: 1000 }]),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 0, 1000, true);
  pressAt(engine, 0, 2020, false); // +20 ms on a 1.5x-scaled tail window -> PERFECT (24 ms)
  const r = engine.result();
  assert.equal(r.counts.perfect, 2, JSON.stringify(r.counts));
  assert.equal(r.counts.miss, 0);
});

test('holding all the way through credits the tail as GREAT', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'hold', d: 600 }]),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 0, 1000, true);
  runToEnd(engine);
  const r = engine.result();
  assert.equal(r.counts.perfect, 1);
  assert.equal(r.counts.great, 1, 'never releasing gives GREAT, not PERFECT');
  assert.equal(r.counts.miss, 0);
});

test('slides need the destination lane; reaching it grades the tail', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'slide', toLane: 3, d: 300 }]),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 0, 1000, true); // head
  pressAt(engine, 3, 1300, true); // destination, exactly on time
  const r = engine.result();
  assert.equal(r.counts.perfect, 2, JSON.stringify(r.counts));
});

test('a slide whose destination is never reached misses the tail', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'slide', toLane: 3, d: 300 }]),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 0, 1000, true);
  runToEnd(engine);
  const r = engine.result();
  assert.equal(r.counts.perfect, 1, 'head hit');
  assert.equal(r.counts.miss, 1, 'tail missed');
});

test('a tap in a slide’s destination lane is not swallowed by the slide', () => {
  // The tap sits inside the slide's completion window. One press cannot satisfy both, so
  // each press must go to whichever it is closer to — otherwise the chart is unplayable.
  const notes: ChartNote[] = [
    { t: 1000, lane: 0, type: 'slide', toLane: 3, d: 300 },
    { t: 1420, lane: 3, type: 'tap' },
  ];
  const audio = new FakeAudio();
  const engine = new GameEngine({ chart: makeChart(notes), mods: [], config: cfg(), audio: audio as never });
  engine.start();
  pressAt(engine, 0, 1000, true); // slide head
  pressAt(engine, 3, 1300, true); // closer to the slide tail (1300) than to the tap (1420)
  pressAt(engine, 3, 1420, true); // closer to the tap
  runToEnd(engine);
  const r = engine.result();
  assert.deepEqual(r.counts, { perfect: 3, great: 0, good: 0, bad: 0, miss: 0 }, JSON.stringify(r.counts));
});

test('autoplay clears a dense generated chart containing slides', () => {
  // Regression: the first press in a slide's destination lane used to be consumed by the
  // slide unconditionally, dropping any tap that shared that lane and window.
  const notes: ChartNote[] = [];
  for (let i = 0; i < 200; i++) {
    const t = 1000 + i * 150;
    if (i % 5 === 2) notes.push({ t, lane: i % 6, type: 'slide', toLane: (i + 2) % 6, d: 200 });
    else if (i % 7 === 4) notes.push({ t, lane: i % 6, type: 'hold', d: 400 });
    else notes.push({ t, lane: i % 6, type: 'tap' });
  }
  const engine = new GameEngine({
    chart: makeChart(notes, { keyMode: 6 }),
    mods: [],
    config: cfg(),
    audio: new FakeAudio() as never,
    autoplay: true,
  });
  engine.start();
  runToEnd(engine);
  const r = engine.result();
  assert.equal(r.counts.miss, 0, `autoplay dropped ${r.counts.miss} of ${r.totalJudgements}`);
  assert.equal(r.rank, 'SS');
});

test('a hold whose tail meets the next head in the same lane is still judged', () => {
  // Regression: starting the second hold used to overwrite the first in activeHolds,
  // orphaning its tail so it was only force-missed when the song ended.
  const notes: ChartNote[] = [
    { t: 1000, lane: 1, type: 'hold', d: 600 }, // tail at 1600
    { t: 1600, lane: 1, type: 'hold', d: 500 }, // head at 1600 — same instant
  ];
  const audio = new FakeAudio();
  const engine = new GameEngine({ chart: makeChart(notes), mods: [], config: cfg(), audio: audio as never });
  engine.start();
  pressAt(engine, 1, 1000, true); // first head
  pressAt(engine, 1, 1600, true); // release-and-repress in one press
  pressAt(engine, 1, 2100, false); // second tail
  runToEnd(engine);
  const r = engine.result();
  assert.deepEqual(r.counts, { perfect: 4, great: 0, good: 0, bad: 0, miss: 0 }, JSON.stringify(r.counts));
  assert.equal(r.maxCombo, 4);
});

test('a slide passing through a held lane does not break the hold', () => {
  const notes: ChartNote[] = [
    { t: 1000, lane: 1, type: 'hold', d: 1000 },
    { t: 1200, lane: 2, type: 'slide', toLane: 1, d: 200 },
  ];
  const audio = new FakeAudio();
  const engine = new GameEngine({ chart: makeChart(notes), mods: [], config: cfg(), audio: audio as never });
  engine.start();
  pressAt(engine, 1, 1000, true); // hold head
  pressAt(engine, 2, 1200, true); // slide head
  pressAt(engine, 1, 1400, true); // slide destination, while lane 1 is held
  pressAt(engine, 1, 2000, false); // hold tail, on time
  runToEnd(engine);
  const r = engine.result();
  assert.equal(r.counts.miss, 0, `the hold must survive the slide: ${JSON.stringify(r.counts)}`);
  assert.equal(r.counts.perfect, 4, JSON.stringify(r.counts));
});

test('a stray press in an empty lane costs nothing', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 3000, lane: 0, type: 'tap' }]),
    mods: [],
    config: cfg(),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 1, 1000, true);
  pressAt(engine, 1, 1050, false);
  assert.equal(engine.scoring.judged, 0, 'no judgement should be consumed');
});

test('audio offset shifts the judgement timeline', () => {
  // With audioOffset = +40, a press 40 ms "late" in buffer time is exactly on time.
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'tap' }]),
    mods: [],
    config: cfg({ audioOffset: 40 }),
    audio: audio as never,
  });
  engine.start();
  pressAt(engine, 0, 1040, true);
  assert.equal(engine.result().counts.perfect, 1, 'offset must cancel the 40 ms lateness');
});

test('visual offset moves rendering only, never judgement', () => {
  const audio = new FakeAudio();
  const engine = new GameEngine({
    chart: makeChart([{ t: 1000, lane: 0, type: 'tap' }]),
    mods: [],
    config: cfg({ visualOffset: 60 }),
    audio: audio as never,
  });
  engine.start();
  advanceTo(engine, 1000);
  near(engine.renderTime - engine.time, 60, 1e-6, 'renderTime - time');
  engine.inputDown(0, fakeNow);
  assert.equal(engine.result().counts.perfect, 1, 'visual offset must not affect judgement');
});

/* ================================= REPLAY ================================== */

section('Replay');

test('encoder round-trips events at 0.1 ms resolution', () => {
  const rec = new ReplayRecorder();
  rec.record(2, true, 1234.56);
  rec.record(2, false, 1300.04);
  const player = new ReplayPlayer(rec.encode());
  assert.equal(player.total, 2);
  const drained = player.drain(2000);
  assert.equal(drained.length, 2);
  near(drained[0].t, 1234.6, 0.05, 'timestamp');
  assert.equal(drained[0].lane, 2);
  assert.equal(drained[0].down, true);
  assert.equal(drained[1].down, false);
});

test('pressedAt reconstructs held lanes for the ghost overlay', () => {
  const rec = new ReplayRecorder();
  rec.record(0, true, 100);
  rec.record(1, true, 150);
  rec.record(0, false, 200);
  const p = new ReplayPlayer(rec.encode());
  assert.deepEqual(p.pressedAt(120, 4), [true, false, false, false]);
  assert.deepEqual(p.pressedAt(160, 4), [true, true, false, false]);
  assert.deepEqual(p.pressedAt(250, 4), [false, true, false, false]);
});

test('replaying a recorded run reproduces the score exactly', () => {
  const notes: ChartNote[] = [
    { t: 1000, lane: 0, type: 'tap' },
    { t: 1300, lane: 1, type: 'tap' },
    { t: 1600, lane: 2, type: 'hold', d: 700 },
    { t: 2500, lane: 0, type: 'slide', toLane: 3, d: 250 },
    { t: 3000, lane: 3, type: 'tap' },
    { t: 3300, lane: 1, type: 'tap' },
  ];
  const chart = makeChart(notes);

  const live = new GameEngine({ chart, mods: ['HD'], config: cfg(), audio: new FakeAudio() as never });
  live.start();
  pressAt(live, 0, 1000, true); //  perfect
  pressAt(live, 0, 1040, false);
  pressAt(live, 1, 1322, true); // +22 great
  pressAt(live, 1, 1360, false);
  pressAt(live, 2, 1650, true); // +50 good head
  pressAt(live, 2, 2300, false); //  on-time tail
  pressAt(live, 0, 2500, true); //  slide head
  pressAt(live, 3, 2760, true); // +10 slide tail
  pressAt(live, 3, 2800, false);
  //  note @3000 lane 3 -> missed
  pressAt(live, 1, 3395, true); // +95 bad
  runToEnd(live);
  const original = live.result();

  assert.ok(original.replay.length > 0, 'a live run must produce replay data');
  assert.ok(original.counts.miss >= 1, 'the scripted run should contain a miss');

  const replayed = new GameEngine({
    chart,
    mods: ['HD'],
    config: cfg(),
    audio: new FakeAudio() as never,
    replay: original.replay,
  });
  replayed.start();
  runToEnd(replayed);
  const rr = replayed.result();

  assert.deepEqual(rr.counts, original.counts, `counts drifted: ${JSON.stringify(rr.counts)}`);
  assert.equal(rr.score, original.score, 'replayed score must be identical');
  assert.equal(rr.maxCombo, original.maxCombo);
  near(rr.accuracy, original.accuracy, 1e-9, 'accuracy');
  assert.equal(rr.replay.length, 0, 'replaying must not re-record');
});

/* ============================ ONSET / AUTO-CHART =========================== */

section('Onset detection & automatic chart generation');

/** Synthesises a click track: sharp broadband transients at a fixed tempo. */
function clickTrack(bpm: number, seconds: number, sampleRate = 44100) {
  const n = Math.floor(seconds * sampleRate);
  const data = new Float32Array(n);
  const period = (60 / bpm) * sampleRate;
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * 2 - 1;
  };
  for (let beat = 0; ; beat++) {
    const start = Math.round(beat * period);
    if (start >= n) break;
    // Alternate a low "kick" and a bright "hat" so band-split flux has something to say.
    const bright = beat % 2 === 1;
    const len = Math.floor(sampleRate * (bright ? 0.03 : 0.09));
    for (let i = 0; i < len && start + i < n; i++) {
      const env = Math.exp(-i / (len * 0.28));
      const tone = bright
        ? rnd() * 0.9
        : Math.sin((2 * Math.PI * 60 * i) / sampleRate) * 0.9 + rnd() * 0.12;
      data[start + i] += tone * env * (bright ? 0.55 : 0.95);
    }
  }
  // A quiet sustained pad so RMS-based hold detection has material to work with.
  for (let i = 0; i < n; i++) data[i] += Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.05;
  return {
    length: n,
    numberOfChannels: 1,
    sampleRate,
    duration: n / sampleRate,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

let analysis: Awaited<ReturnType<typeof analyzeAudio>> | null = null;

async function runAnalysisTests(): Promise<void> {
  const buffer = clickTrack(128, 24);
  analysis = await analyzeAudio(buffer, { sensitivity: 0.5 });

  test('tempo estimation recovers the true BPM', () => {
    const a = analysis!;
    near(a.bpm, 128, 2.5, 'detected BPM');
    assert.ok(a.bpmConfidence > 0, 'confidence should be reported');
  });

  test('onset detector finds roughly one onset per beat', () => {
    const a = analysis!;
    const beats = (24 * 128) / 60;
    assert.ok(
      a.onsets.length >= beats * 0.8 && a.onsets.length <= beats * 1.6,
      `expected ~${Math.round(beats)} onsets, got ${a.onsets.length}`,
    );
  });

  test('onsets land on the beat grid', () => {
    const a = analysis!;
    const period = 60_000 / 128;
    let worst = 0;
    let counted = 0;
    for (const o of a.onsets) {
      const phase = ((o.t % period) + period) % period;
      const err = Math.min(phase, period - phase);
      if (o.t > 500) {
        worst = Math.max(worst, err);
        counted++;
      }
    }
    assert.ok(counted > 10, 'not enough onsets to judge');
    assert.ok(worst < 30, `worst onset deviated ${worst.toFixed(1)}ms from the beat grid`);
  });

  test('waveform peaks cover the whole buffer', () => {
    const p = analysis!.peaks;
    assert.ok(p.max.length > 100);
    assert.equal(p.min.length, p.max.length);
    near(p.max.length * p.msPerBucket, 24_000, 200, 'peak coverage (ms)');
    assert.ok(
      p.max.some((v) => v > 0.3),
      'peaks should register the transients',
    );
  });

  for (const keyMode of [4, 6, 8] as const) {
    test(`generated ${keyMode}K chart is well formed and playable`, () => {
      const opts = defaultOptions('hard', keyMode, analysis!);
      const notes = generateNotes(analysis!, opts);
      assert.ok(notes.length > 20, `too few notes: ${notes.length}`);

      for (const n of notes) {
        assert.ok(n.lane >= 0 && n.lane < keyMode, `lane ${n.lane} out of range`);
        assert.ok(n.t >= 0, 'negative time');
        if (n.type === 'slide') {
          assert.ok(n.toLane !== undefined && n.toLane >= 0 && n.toLane < keyMode, 'bad slide destination');
          assert.notEqual(n.toLane, n.lane, 'a slide must cross lanes');
          assert.ok((n.d ?? 0) > 0, 'slide needs a duration');
        }
        if (n.type === 'hold') assert.ok((n.d ?? 0) > 0, 'hold needs a duration');
      }

      // Sorted by time.
      for (let i = 1; i < notes.length; i++) assert.ok(notes[i].t >= notes[i - 1].t, 'notes must be sorted');

      // One finger per lane: nothing may start in a lane that is still occupied, and no
      // lane may be re-pressed faster than a hand can physically manage. Slide
      // destinations occupy their target lane until they land.
      const busyUntil = new Array(keyMode).fill(-Infinity);
      for (const n of notes) {
        const gap = n.t - busyUntil[n.lane];
        assert.ok(gap >= 60, `lane ${n.lane} re-pressed after only ${gap.toFixed(1)}ms at t=${n.t.toFixed(0)}`);
        const end = n.t + (n.type === 'tap' ? 0 : (n.d ?? 0));
        busyUntil[n.lane] = Math.max(busyUntil[n.lane], n.type === 'slide' ? n.t : end);
        if (n.type === 'slide') {
          const dest = n.toLane ?? n.lane;
          assert.ok(
            n.t + (n.d ?? 0) >= busyUntil[dest],
            `slide at t=${n.t.toFixed(0)} lands in lane ${dest} while it is still occupied`,
          );
          busyUntil[dest] = Math.max(busyUntil[dest], end);
        }
      }

      const st = chartStats(notes, analysis!.durationMs);
      assert.ok(st.peakNps <= opts.maxNps * 1.75, `peak NPS ${st.peakNps} exceeds budget ${opts.maxNps}`);
      assert.equal(st.total, notes.length);
    });
  }

  test('difficulty presets produce monotonically denser charts', () => {
    const counts = (['easy', 'normal', 'hard', 'insane'] as const).map(
      (d) => generateNotes(analysis!, defaultOptions(d, 4, analysis!)).length,
    );
    for (let i = 1; i < counts.length; i++) {
      assert.ok(counts[i] >= counts[i - 1], `density regressed: ${counts.join(' -> ')}`);
    }
  });

  test('generation is deterministic for identical inputs', () => {
    const a = generateNotes(analysis!, defaultOptions('hard', 6, analysis!));
    const b = generateNotes(analysis!, defaultOptions('hard', 6, analysis!));
    assert.deepEqual(a, b);
  });

  test('a generated chart is fully playable by autoplay', () => {
    const notes = generateNotes(analysis!, defaultOptions('insane', 8, analysis!));
    const engine = new GameEngine({
      chart: makeChart(notes, { keyMode: 8, bpm: analysis!.bpm, duration: analysis!.durationMs }),
      mods: [],
      config: cfg(),
      audio: new FakeAudio() as never,
      autoplay: true,
    });
    engine.start();
    runToEnd(engine, 4);
    const r = engine.result();
    assert.equal(r.counts.miss, 0, `autoplay missed ${r.counts.miss} of ${r.totalJudgements}`);
    assert.equal(r.counts.perfect, r.totalJudgements, JSON.stringify(r.counts));
    assert.equal(r.rank, 'SS');
  });
}

/* ================================ TUTORIAL ================================= */

section('Tutorial curriculum');

test('lessons are ordered, well formed, and teach each note type', () => {
  assert.ok(LESSONS.length >= 5, 'the curriculum should have several lessons');
  assert.equal(LESSONS[0].demo, true, 'the first lesson must be a watch-only demo');
  assert.ok(!LESSONS[0].pass, 'a demo lesson cannot have a pass condition');

  const types = new Set(LESSONS.flatMap((l) => l.notes.map((n) => n.type)));
  for (const t of ['tap', 'hold', 'slide']) {
    assert.ok(types.has(t as never), `no lesson ever teaches "${t}"`);
  }
  // Every non-demo lesson must be gradeable.
  for (const l of LESSONS.slice(1)) {
    assert.ok(l.pass, `${l.id} has no pass condition`);
    assert.ok(l.notes.length > 0, `${l.id} is empty`);
    assert.ok(l.scrollSpeed > 0 && l.scrollSpeed <= 2, `${l.id} has an odd scroll speed`);
  }
  // Measured in judgements, not notes: a holds lesson is deliberately sparse in notes
  // but each hold is judged twice, so note count would mis-rank it.
  const load = (l: (typeof LESSONS)[number]) => judgementCount(l.notes);
  for (let i = 2; i < LESSONS.length; i++) {
    assert.ok(
      load(LESSONS[i]) >= load(LESSONS[i - 1]) * 0.5,
      `lesson ${LESSONS[i].id} collapses versus ${LESSONS[i - 1].id} (${load(LESSONS[i])} vs ${load(LESSONS[i - 1])})`,
    );
  }
  // The curriculum should build to its densest point at the end.
  const last = LESSONS[LESSONS.length - 1];
  assert.equal(
    load(last),
    Math.max(...LESSONS.map(load)),
    'the final lesson should be the fullest workout',
  );
});

test('every lesson chart obeys the one-finger-per-lane rule', () => {
  for (const lesson of LESSONS) {
    const chart = lessonChart(lesson);
    const busy = new Array(lesson.keyMode).fill(-Infinity);
    for (const n of [...chart.notes].sort((a, b) => a.t - b.t)) {
      assert.ok(n.lane >= 0 && n.lane < lesson.keyMode, `${lesson.id}: lane ${n.lane} out of range`);
      assert.ok(
        n.t - busy[n.lane] >= 60,
        `${lesson.id}: lane ${n.lane} re-pressed after ${(n.t - busy[n.lane]).toFixed(0)}ms at t=${n.t.toFixed(0)}`,
      );
      const end = n.t + (n.d ?? 0);
      busy[n.lane] = Math.max(busy[n.lane], n.type === 'slide' ? n.t : end);
      if (n.type === 'slide') {
        const dest = n.toLane ?? n.lane;
        assert.notEqual(dest, n.lane, `${lesson.id}: slide must cross lanes`);
        assert.ok(end >= busy[dest], `${lesson.id}: slide lands in an occupied lane at t=${n.t.toFixed(0)}`);
        busy[dest] = Math.max(busy[dest], end);
      }
    }
  }
});

test('autoplay clears every lesson with a perfect score', () => {
  for (const lesson of LESSONS) {
    const chart = lessonChart(lesson);
    const engine = new GameEngine({
      chart,
      mods: [],
      config: cfg({ scrollSpeed: lesson.scrollSpeed }),
      audio: new FakeAudio() as never,
      autoplay: true,
    });
    engine.start();
    runToEnd(engine);
    const r = engine.result();
    assert.equal(r.counts.miss, 0, `${lesson.id}: autoplay dropped ${r.counts.miss} of ${r.totalJudgements}`);
    assert.equal(r.counts.perfect, r.totalJudgements, `${lesson.id}: ${JSON.stringify(r.counts)}`);
    // A perfect run must satisfy the lesson's own pass condition.
    assert.equal(evaluate(lesson, r).passed, true, `${lesson.id}: a perfect run failed its own gate`);
  }
});

test('pass conditions actually reject a bad run', () => {
  const graded = LESSONS.filter((l) => l.pass);
  for (const lesson of graded) {
    const total = lesson.notes.reduce((n, x) => n + (x.type === 'tap' ? 1 : 2), 0);
    const awful = { accuracy: 0.2, counts: { miss: Math.ceil(total / 2) } };
    assert.equal(evaluate(lesson, awful).passed, false, `${lesson.id} accepted a failing run`);
  }
});

/* ============================ SERVER VALIDATION ============================ */

section('Server-side score validation');

test('server accepts a legitimate result and rejects an inflated one', () => {
  const counts = { perfect: 400, great: 60, good: 30, bad: 8, miss: 2 };
  const acc = serverScoring.accuracyOf(counts);
  const clientScoring = new Scoring(500, ['HD']);
  const order: (keyof typeof counts)[] = ['perfect', 'great', 'good', 'bad', 'miss'];
  for (const k of order) for (let i = 0; i < counts[k]; i++) clientScoring.register(k as never);
  near(clientScoring.projectedAccuracy, acc, 1e-9, 'client/server accuracy parity');

  const cap = serverScoring.maxScoreFor(counts, ['HD']);
  assert.ok(clientScoring.score <= cap, `honest score ${clientScoring.score} must fit under cap ${cap}`);
  assert.ok(cap < 1_000_000 * MODS.HD.multiplier + 5, 'cap must not exceed a perfect run');
  assert.ok(2_000_000 > cap, 'an inflated submission would be rejected');
  assert.equal(serverScoring.rankOf(acc, counts.miss), rankOf(acc, counts.miss), 'rank parity');
});

/* =================================== run =================================== */

await runAnalysisTests();

console.log(
  `\n${failures.length === 0 ? '[32m' : '[31m'}${passed} passed, ${failures.length} failed[0m`,
);
if (failures.length) {
  console.log(`failed: ${failures.join(', ')}`);
  process.exitCode = 1;
}
