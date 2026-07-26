import type { Chart, ChartNote, KeyMode } from '../types';

/* -------------------------------------------------------------------------- *
 *  Tutorial curriculum.
 *
 *  Every lesson is a real Chart played by the real GameEngine — nothing here is
 *  a mock. They all ride the same 96 BPM built-in track ("First Steps"), so the
 *  audio decodes once and every lesson shares one obvious, countable pulse.
 * -------------------------------------------------------------------------- */

/** ms per beat at 96 BPM */
const BEAT = 60_000 / 96;
/** Lessons start two bars in, giving the player a bar to find the pulse. */
const START = BEAT * 8;

const at = (beat: number) => START + beat * BEAT;

const tap = (beat: number, lane: number): ChartNote => ({ t: at(beat), lane, type: 'tap' });
const hold = (beat: number, lane: number, beats: number): ChartNote => ({
  t: at(beat),
  lane,
  type: 'hold',
  d: beats * BEAT,
});
const slide = (beat: number, lane: number, toLane: number): ChartNote => ({
  t: at(beat),
  lane,
  toLane,
  type: 'slide',
  d: BEAT * 0.5,
});

export interface Lesson {
  id: string;
  title: string;
  /** one-line objective shown on the brief card and during play */
  goal: string;
  /** the teaching text */
  detail: string;
  tips: string[];
  keyMode: KeyMode;
  notes: ChartNote[];
  /** plays itself — the player just watches */
  demo?: boolean;
  /** slower approach speed for the early lessons */
  scrollSpeed: number;
  od: number;
  /** pass conditions; omitted entirely for demo lessons */
  pass?: { minAccuracy?: number; maxMiss?: number };
}

export const LESSONS: Lesson[] = [
  {
    id: 'watch',
    title: '第 1 课 · 看懂界面',
    goal: '先什么都不用做，看一遍就好',
    detail:
      '音符从上方落下，撞到底部那条发光的横线时就该按下。这条线叫「判定线」，它会随着音乐的节拍呼吸式脉动 —— 跟着它的节奏走，你就跟上了音乐。',
    tips: ['下方 4 条竖着的通道叫「轨道」', '每条轨道对应一个按键', '这一课由电脑自动演示，你只要看'],
    keyMode: 4,
    scrollSpeed: 0.8,
    od: 3,
    demo: true,
    notes: [
      tap(0, 0), tap(2, 1), tap(4, 2), tap(6, 3),
      tap(8, 3), tap(10, 2), tap(12, 1), tap(14, 0),
      hold(16, 1, 2), tap(20, 2), tap(22, 3),
    ],
  },
  {
    id: 'tap',
    title: '第 2 课 · 单点',
    goal: '音符到线时，按下对应的键',
    detail:
      '最基本的音符是「单点」：在它碰到判定线的瞬间按一下对应按键，然后马上松开。按早或按晚都会降低评价，但只要落在窗口内就算命中。',
    tips: ['默认键位：D F J K 对应从左到右 4 条轨道', '每 2 拍才有一个音符，不用紧张', '目标：漏掉不超过 1 个'],
    keyMode: 4,
    scrollSpeed: 0.8,
    od: 3,
    pass: { maxMiss: 1 },
    notes: [
      tap(0, 0), tap(2, 1), tap(4, 2), tap(6, 3),
      tap(8, 2), tap(10, 1), tap(12, 0), tap(14, 3),
      tap(16, 1), tap(18, 2), tap(20, 0), tap(22, 3),
    ],
  },
  {
    id: 'stream',
    title: '第 3 课 · 交替与连打',
    goal: '跟上连续的音符，保持连击不断',
    detail:
      '音符会连成一串。连续命中会累积「连击（Combo）」，连击越长分数越高 —— 而且断在中段比断在开头或结尾更亏。放松手腕，让两只手交替着来。',
    tips: ['音符变成每 1 拍一个', '左右手轮流按，比单手连按轻松得多', '目标：漏掉不超过 2 个'],
    keyMode: 4,
    scrollSpeed: 0.9,
    od: 4,
    pass: { maxMiss: 2 },
    notes: [
      tap(0, 1), tap(1, 2), tap(2, 1), tap(3, 2),
      tap(4, 0), tap(5, 3), tap(6, 0), tap(7, 3),
      tap(8, 1), tap(9, 2), tap(10, 1), tap(11, 2),
      tap(12, 0), tap(13, 1), tap(14, 2), tap(15, 3),
      tap(16, 3), tap(17, 2), tap(18, 1), tap(19, 0),
      tap(20, 0), tap(22, 3),
    ],
  },
  {
    id: 'hold',
    title: '第 4 课 · 长按',
    goal: '按住不放，直到尾部经过判定线再松手',
    detail:
      '「长按」音符是一条长条：头部到线时按下，然后一直按住，等尾部到线时才松开。松手的时刻同样会被判定 —— 提前松手会直接判 Miss 并断掉连击，所以宁可多按一点点。',
    tips: ['长条中间有三道竖纹，那就是长按', '按住期间轨道会持续喷出粒子', '一直按到底不松也算命中，只是评价略低'],
    keyMode: 4,
    scrollSpeed: 0.85,
    od: 3,
    pass: { maxMiss: 2 },
    notes: [
      hold(0, 1, 2), hold(4, 2, 2), tap(8, 0), tap(9, 3),
      hold(10, 0, 3), hold(14, 3, 3),
      tap(18, 1), tap(19, 2), hold(20, 2, 2),
    ],
  },
  {
    id: 'slide',
    title: '第 5 课 · 滑键',
    goal: '先按起点轨道，再按箭头指向的终点轨道',
    detail:
      '「滑键」跨越两条轨道：它带一个箭头和一条斜向的光带。先在起点轨道按下，然后在光带抵达终点时按下终点轨道。这是唯一一种需要两次按键的音符。',
    tips: ['起点和终点各判定一次，共 2 个判定', '触屏时横向拖过去就行', '看箭头方向，别按反了'],
    keyMode: 4,
    scrollSpeed: 0.85,
    od: 3,
    pass: { maxMiss: 3 },
    notes: [
      slide(0, 0, 1), slide(4, 3, 2), tap(8, 1), tap(9, 2),
      slide(10, 1, 3), slide(14, 2, 0),
      tap(18, 0), slide(20, 0, 2),
    ],
  },
  {
    id: 'accuracy',
    title: '第 6 课 · 精度与评价',
    goal: '争取更多 PERFECT，准确率达到 80%',
    detail:
      '每次命中都按误差分五档：PERFECT ±16ms、GREAT ±33ms、GOOD ±66ms、BAD ±100ms，再差就是 MISS。判定线下方有一条偏差刻度尺 —— 刻度偏左说明你按早了，偏右说明按晚了。如果总是偏向一边，去「校准」页面调整偏移即可。',
    tips: ['准确率决定最终评级：SS 需要 99% 且零 Miss', '刻度尺会实时显示你每一次的误差', '目标：准确率 ≥ 80%'],
    keyMode: 4,
    scrollSpeed: 1,
    od: 5,
    pass: { minAccuracy: 0.8 },
    notes: [
      tap(0, 0), tap(1, 1), tap(2, 2), tap(3, 3),
      hold(4, 0, 2), tap(6, 2), tap(7, 3),
      tap(8, 1), tap(9, 2), slide(10, 3, 1),
      tap(12, 0), tap(13, 1), tap(14, 2), tap(15, 3),
      hold(16, 2, 2), tap(18, 0), tap(19, 1),
      tap(20, 3), tap(21, 2), tap(22, 1), tap(23, 0),
    ],
  },
  {
    id: 'graduation',
    title: '第 7 课 · 综合实战',
    goal: '把学到的全部用上，准确率达到 75%',
    detail:
      '单点、长按、滑键一起来。这一段的密度接近正式谱面的 Easy 难度 —— 通过它，你就可以去选曲页面开始正式游玩了。',
    tips: ['稳住节奏比抢快更重要', '断了连击不要慌，后面还能追回来', '结算页会给出你的偏差统计与改进建议'],
    keyMode: 4,
    scrollSpeed: 1,
    od: 4.5,
    pass: { minAccuracy: 0.75 },
    notes: [
      tap(0, 0), tap(1, 1), tap(2, 2), tap(2.5, 3),
      hold(4, 1, 2), tap(6, 3), tap(6.5, 2),
      tap(8, 0), tap(8.5, 1), tap(9, 2), slide(10, 3, 1),
      tap(12, 0), tap(12.5, 2), tap(13, 3), tap(14, 1),
      hold(15, 0, 2), tap(17, 2), tap(17.5, 3),
      slide(18, 2, 0), tap(20, 3), tap(20.5, 2), tap(21, 1), tap(21.5, 0),
      tap(22, 1), tap(22.5, 2), tap(23, 3),
    ],
  },
];

/** Wraps a lesson into a Chart the engine can run directly. */
export function lessonChart(lesson: Lesson): Chart {
  const last = lesson.notes.reduce((m, n) => Math.max(m, n.t + (n.d ?? 0)), 0);
  return {
    id: `tutorial-${lesson.id}`,
    title: lesson.title,
    artist: 'NeonBeat 教程',
    difficulty: lesson.goal,
    level: 1,
    keyMode: lesson.keyMode,
    bpm: 96,
    offset: 0,
    od: lesson.od,
    audioUrl: 'builtin:first-steps',
    duration: Math.round(last + 2200),
    notes: lesson.notes,
    source: 'builtin',
  };
}

export interface LessonOutcome {
  passed: boolean;
  reason: string;
}

export function evaluate(
  lesson: Lesson,
  result: { accuracy: number; counts: { miss: number } },
): LessonOutcome {
  if (!lesson.pass) return { passed: true, reason: '演示完成' };
  const { minAccuracy, maxMiss } = lesson.pass;
  if (maxMiss !== undefined && result.counts.miss > maxMiss) {
    return { passed: false, reason: `漏掉了 ${result.counts.miss} 个音符，目标是不超过 ${maxMiss} 个` };
  }
  if (minAccuracy !== undefined && result.accuracy < minAccuracy) {
    return {
      passed: false,
      reason: `准确率 ${(result.accuracy * 100).toFixed(1)}%，目标是 ${(minAccuracy * 100).toFixed(0)}%`,
    };
  }
  return { passed: true, reason: '达成目标' };
}

const PROGRESS_KEY = 'neonbeat.tutorial.progress';

/** Index of the highest lesson the player has cleared, or -1. */
export function loadProgress(): number {
  const raw = Number(localStorage.getItem(PROGRESS_KEY));
  return Number.isFinite(raw) ? Math.min(raw, LESSONS.length - 1) : -1;
}

export function saveProgress(index: number): void {
  if (index > loadProgress()) localStorage.setItem(PROGRESS_KEY, String(index));
}

export function resetProgress(): void {
  localStorage.removeItem(PROGRESS_KEY);
}
