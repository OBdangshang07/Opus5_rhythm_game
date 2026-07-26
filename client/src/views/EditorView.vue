<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError } from '@/api/client';
import { audioEngine, useGameStore } from '@/stores/game';
import { useSession } from '@/stores/session';
import { analyzeAudio, estimateTempo, type AudioAnalysis } from '@/core/chart/analysis';
import { chartStats, defaultOptions, DIFFICULTY_PRESETS, generateNotes, type DifficultyKey } from '@/core/chart/autogen';
import { BUILTIN_TRACKS, isBuiltin } from '@/core/audio/synth';
import { laneHue } from '@/core/render/Layout';
import { clamp, KEY_MODES, type Chart, type ChartNote, type KeyMode, type NoteType } from '@/core/types';

const route = useRoute();
const router = useRouter();
const game = useGameStore();
const session = useSession();
const audio = audioEngine();

/* ---------------------------------- state --------------------------------- */

type Tool = 'tap' | 'hold' | 'slide' | 'erase';

const meta = reactive({
  title: '未命名',
  artist: 'Unknown',
  difficulty: 'Normal',
  level: 5,
  keyMode: 4 as KeyMode,
  bpm: 128,
  offset: 0,
  od: 5,
  audioUrl: '',
  duration: 0,
  isPublic: true,
});

const notes = ref<ChartNote[]>([]);
const editingId = ref<string | null>(null);
const analysis = shallowRef<AudioAnalysis | null>(null);
const buffer = shallowRef<AudioBuffer | null>(null);

const tool = ref<Tool>('tap');
const snapDivisor = ref(4);
const snapEnabled = ref(true);
const zoom = ref(0.34); // px per ms
const scrollMs = ref(0);
const playhead = ref(0);
const selected = ref<number | null>(null);
const previewHits = ref(true);

const busy = ref(false);
const status = ref<string | null>(null);
const statusKind = ref<'info' | 'error' | 'ok'>('info');
const progress = ref(0);
const progressLabel = ref('');

const genDifficulty = ref<DifficultyKey>('normal');
const genSensitivity = ref(0.5);
const genOptions = reactive({ holds: true, slides: true, chords: true, snap: true });

const canvasEl = ref<HTMLCanvasElement | null>(null);
const wrapEl = ref<HTMLDivElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let raf = 0;
let dpr = 1;
let lastPreviewTime = 0;

const stats = computed(() => chartStats(notes.value, meta.duration));
const beatMs = computed(() => 60_000 / Math.max(20, meta.bpm));
const stepMs = computed(() => beatMs.value / Math.max(1, snapDivisor.value));
const hasAudio = computed(() => buffer.value !== null);

function say(msg: string, kind: 'info' | 'error' | 'ok' = 'info') {
  status.value = msg;
  statusKind.value = kind;
}

/* ------------------------------ layout metrics ----------------------------- */

const OVERVIEW_H = 44;
const RULER_H = 22;
const WAVE_H = 78;
const LANE_H = 34;

const gridTop = OVERVIEW_H + RULER_H + WAVE_H;
const canvasCssHeight = computed(() => gridTop + meta.keyMode * LANE_H + 8);

const timeOfX = (x: number) => scrollMs.value + x / zoom.value;

function snap(t: number): number {
  if (!snapEnabled.value) return Math.max(0, t);
  const rel = t - meta.offset;
  return Math.max(0, Math.round(rel / stepMs.value) * stepMs.value + meta.offset);
}

/* -------------------------------- audio load ------------------------------- */

async function loadFile(file: File) {
  busy.value = true;
  progress.value = 0;
  progressLabel.value = '解码音频';
  say(`正在解码 ${file.name}`);
  try {
    await audio.unlock();
    const buf = await audio.loadFile(file, (f) => (progress.value = f * 0.35));
    buffer.value = buf;
    meta.duration = Math.round(buf.duration * 1000);
    if (meta.title === '未命名') meta.title = file.name.replace(/\.[^.]+$/, '');

    progressLabel.value = '分析频谱 / onset';
    const res = await analyzeAudio(buf, {
      sensitivity: genSensitivity.value,
      onProgress: (f, label) => {
        progress.value = 0.35 + f * 0.6;
        progressLabel.value = label;
      },
    });
    analysis.value = res;
    meta.bpm = res.bpm;
    meta.offset = Math.round(res.offsetMs);

    progressLabel.value = '上传音频';
    if (session.isLoggedIn) {
      const up = await api.uploadAudio(file, (f) => (progress.value = 0.95 + f * 0.05));
      meta.audioUrl = up.audioUrl;
      say(`已就绪 · BPM ${res.bpm.toFixed(2)} (置信度 ${(res.bpmConfidence * 100).toFixed(0)}%) · 检测到 ${res.onsets.length} 个 onset`, 'ok');
    } else {
      // Without an account the audio stays local; the chart can still be played and exported.
      meta.audioUrl = `local:${file.name}`;
      say(
        `已就绪（未登录，音频仅保留在本地）· BPM ${res.bpm.toFixed(2)} · ${res.onsets.length} 个 onset`,
        'ok',
      );
    }
    game.setLocalBuffer(buf, meta.audioUrl);
    progress.value = 1;
    fitZoom();
  } catch (err) {
    say(err instanceof ApiError ? err.message : (err as Error).message, 'error');
  } finally {
    busy.value = false;
  }
}

async function loadBuiltin(id: string) {
  busy.value = true;
  progressLabel.value = '合成内置音轨';
  progress.value = 0.1;
  try {
    await audio.unlock();
    const buf = await audio.loadUrl(
      id,
      (f) => (progress.value = f * 0.4),
      (s) => (progressLabel.value = s === 'rendering' ? '首次离线合成内置音轨（之后会缓存）' : '读取缓存的内置音轨'),
    );
    buffer.value = buf;
    const spec = BUILTIN_TRACKS[id];
    meta.audioUrl = id;
    meta.title = spec.title;
    meta.artist = spec.artist;
    meta.bpm = spec.bpm;
    meta.offset = 0;
    meta.duration = Math.round(buf.duration * 1000);
    progressLabel.value = '分析频谱 / onset';
    analysis.value = await analyzeAudio(buf, {
      sensitivity: genSensitivity.value,
      onProgress: (f, label) => {
        progress.value = 0.4 + f * 0.6;
        progressLabel.value = label;
      },
    });
    game.setLocalBuffer(buf, id);
    say(`内置音轨已载入 · BPM ${spec.bpm}`, 'ok');
    fitZoom();
  } catch (err) {
    say((err as Error).message, 'error');
  } finally {
    busy.value = false;
  }
}

async function loadExistingChart(id: string) {
  busy.value = true;
  try {
    const { chart } = await api.chart(id);
    editingId.value = chart.id;
    Object.assign(meta, {
      title: chart.title,
      artist: chart.artist,
      difficulty: chart.difficulty,
      level: chart.level,
      keyMode: chart.keyMode,
      bpm: chart.bpm,
      offset: chart.offset,
      od: chart.od,
      audioUrl: chart.audioUrl,
      duration: chart.duration,
      isPublic: chart.isPublic ?? true,
    });
    notes.value = chart.notes.map((n) => ({ ...n }));
    await audio.unlock();
    const buf = await audio.loadUrl(chart.audioUrl, (f) => (progress.value = f));
    buffer.value = buf;
    if (!meta.duration) meta.duration = Math.round(buf.duration * 1000);
    game.setLocalBuffer(buf, chart.audioUrl);
    say(`已载入谱面《${chart.title}》(${chart.notes.length} 键)`, 'ok');
    fitZoom();
  } catch (err) {
    say(err instanceof ApiError ? err.message : (err as Error).message, 'error');
  } finally {
    busy.value = false;
  }
}

function fitZoom() {
  const w = canvasEl.value?.clientWidth ?? 900;
  // Show roughly 8 bars at once.
  const span = beatMs.value * 4 * 8;
  zoom.value = clamp(w / span, 0.02, 2);
  scrollMs.value = 0;
}

/* ------------------------------ generate chart ----------------------------- */

async function generate() {
  const a = analysis.value;
  if (!a) return say('先载入音频', 'error');
  busy.value = true;
  try {
    if (Math.abs(a.bpm - meta.bpm) > 0.01 || Math.abs(a.offsetMs - meta.offset) > 1) {
      // Respect manual BPM/offset edits.
    }
    const opts = defaultOptions(genDifficulty.value, meta.keyMode, { bpm: meta.bpm, offsetMs: meta.offset });
    opts.snapToGrid = genOptions.snap;
    opts.snapDivisor = snapDivisor.value;
    if (!genOptions.holds) opts.holdRate = 0;
    if (!genOptions.slides) opts.slideRate = 0;
    if (!genOptions.chords) opts.chordRate = 0;
    notes.value = generateNotes(a, opts);
    const preset = DIFFICULTY_PRESETS[genDifficulty.value];
    meta.difficulty = preset.name;
    meta.level = preset.level;
    meta.od = preset.od;
    selected.value = null;
    say(`已生成 ${notes.value.length} 个音符 (${stats.value.nps} NPS，峰值 ${stats.value.peakNps})`, 'ok');
  } finally {
    busy.value = false;
  }
}

async function reanalyze() {
  if (!buffer.value) return say('先载入音频', 'error');
  busy.value = true;
  try {
    analysis.value = await analyzeAudio(buffer.value, {
      sensitivity: genSensitivity.value,
      onProgress: (f, label) => {
        progress.value = f;
        progressLabel.value = label;
      },
    });
    say(`重新分析完成 · ${analysis.value.onsets.length} 个 onset · BPM ${analysis.value.bpm.toFixed(2)}`, 'ok');
  } finally {
    busy.value = false;
  }
}

function detectBpm() {
  const a = analysis.value;
  if (!a) return say('先载入音频', 'error');
  const t = estimateTempo(a.novelty, a.hopMs);
  meta.bpm = t.bpm;
  meta.offset = Math.round(t.offsetMs);
  say(`BPM ${t.bpm.toFixed(2)} · 偏移 ${meta.offset}ms · 置信度 ${(t.confidence * 100).toFixed(0)}%`, 'ok');
}

/* ------------------------------- persistence ------------------------------ */

function payload() {
  return {
    title: meta.title,
    artist: meta.artist,
    difficulty: meta.difficulty,
    level: meta.level,
    keyMode: meta.keyMode,
    bpm: meta.bpm,
    offset: meta.offset,
    od: meta.od,
    audioUrl: meta.audioUrl,
    duration: meta.duration,
    notes: notes.value,
    source: 'user' as const,
    isPublic: meta.isPublic,
  };
}

async function save() {
  if (!session.isLoggedIn) return say('保存到服务器需要登录', 'error');
  if (!meta.audioUrl || meta.audioUrl.startsWith('local:')) {
    return say('音频尚未上传到服务器（请登录后重新选择音频文件）', 'error');
  }
  if (!notes.value.length) return say('谱面是空的', 'error');
  busy.value = true;
  try {
    const res = editingId.value
      ? await api.updateChart(editingId.value, payload())
      : await api.createChart(payload());
    editingId.value = res.chart.id;
    say(`已保存《${res.chart.title}》(${res.chart.notes.length} 键)`, 'ok');
  } catch (err) {
    say(err instanceof ApiError ? [err.message, ...(err.issues ?? []).map((i) => i.message)].join(' · ') : (err as Error).message, 'error');
  } finally {
    busy.value = false;
  }
}

function exportJson() {
  const data = JSON.stringify({ ...payload(), format: 'neonbeat-chart-v1' }, null, 1);
  const blob = new Blob([data], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${meta.title}-${meta.keyMode}k-${meta.difficulty}.json`.replace(/[\\/:*?"<>|]/g, '_');
  a.click();
  URL.revokeObjectURL(a.href);
  say('已导出 JSON', 'ok');
}

async function importJson(file: File) {
  try {
    const parsed = JSON.parse(await file.text()) as Partial<Chart> & { notes?: ChartNote[] };
    if (!Array.isArray(parsed.notes)) throw new Error('JSON 中缺少 notes 数组');
    Object.assign(meta, {
      title: parsed.title ?? meta.title,
      artist: parsed.artist ?? meta.artist,
      difficulty: parsed.difficulty ?? meta.difficulty,
      level: parsed.level ?? meta.level,
      keyMode: (parsed.keyMode ?? meta.keyMode) as KeyMode,
      bpm: parsed.bpm ?? meta.bpm,
      offset: parsed.offset ?? meta.offset,
      od: parsed.od ?? meta.od,
      duration: parsed.duration ?? meta.duration,
    });
    if (parsed.audioUrl && !parsed.audioUrl.startsWith('local:')) meta.audioUrl = parsed.audioUrl;
    notes.value = parsed.notes.map((n) => ({ ...n }));
    say(`已导入 ${notes.value.length} 个音符`, 'ok');
  } catch (err) {
    say(`导入失败：${(err as Error).message}`, 'error');
  }
}

async function playNow() {
  if (!notes.value.length) return say('谱面是空的', 'error');
  if (!buffer.value) return say('先载入音频', 'error');
  const chart: Chart = {
    id: editingId.value ?? 'editor-preview',
    title: meta.title,
    artist: meta.artist,
    difficulty: meta.difficulty,
    level: meta.level,
    keyMode: meta.keyMode,
    bpm: meta.bpm,
    offset: meta.offset,
    od: meta.od,
    audioUrl: meta.audioUrl || 'local:preview',
    duration: meta.duration,
    notes: notes.value.map((n) => ({ ...n })),
    source: 'user',
  };
  audio.stop();
  game.setChart(chart);
  game.setLocalBuffer(buffer.value, chart.audioUrl);
  game.autoplay = false;
  game.replay = null;
  game.clearBattle();
  await router.push('/play');
}

/* -------------------------------- transport ------------------------------- */

function togglePlay() {
  if (!buffer.value) return;
  if (audio.isPlaying) audio.pause();
  else {
    audio.seek(playhead.value);
    lastPreviewTime = playhead.value;
    audio.resume();
  }
}

function seekTo(ms: number) {
  playhead.value = clamp(ms, 0, meta.duration || audio.durationMs);
  audio.seek(playhead.value);
  lastPreviewTime = playhead.value;
  ensureVisible(playhead.value);
}

function ensureVisible(t: number) {
  const w = canvasEl.value?.clientWidth ?? 900;
  const span = w / zoom.value;
  if (t < scrollMs.value + span * 0.1 || t > scrollMs.value + span * 0.85) {
    scrollMs.value = Math.max(0, t - span * 0.3);
  }
}

/* -------------------------------- note edits ------------------------------- */

interface DragState {
  mode: 'move' | 'resize' | 'slide';
  index: number;
  startT: number;
  startLane: number;
  grabOffset: number;
}
let drag: DragState | null = null;

function noteAt(t: number, lane: number): number {
  const tol = 10 / zoom.value + 24;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < notes.value.length; i++) {
    const n = notes.value[i];
    if (n.lane !== lane) continue;
    const end = n.t + (n.d ?? 0);
    const inside = t >= n.t - tol && t <= end + tol;
    if (!inside) continue;
    const dist = Math.abs(t - n.t);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function addNote(t: number, lane: number): number {
  const type: NoteType = tool.value === 'erase' ? 'tap' : tool.value;
  const note: ChartNote = { t: snap(t), lane, type };
  if (type === 'hold') note.d = Math.max(stepMs.value, beatMs.value);
  if (type === 'slide') {
    note.d = Math.max(80, beatMs.value * 0.5);
    note.toLane = clamp(lane + 1, 0, meta.keyMode - 1);
    if (note.toLane === lane) note.toLane = clamp(lane - 1, 0, meta.keyMode - 1);
  }
  notes.value.push(note);
  notes.value.sort((a, b) => a.t - b.t || a.lane - b.lane);
  return notes.value.indexOf(note);
}

function deleteSelected() {
  if (selected.value === null) return;
  notes.value.splice(selected.value, 1);
  selected.value = null;
}

function clearAll() {
  if (!notes.value.length) return;
  notes.value = [];
  selected.value = null;
  say('已清空谱面');
}

function quantizeAll() {
  notes.value = notes.value.map((n) => ({ ...n, t: snap(n.t) })).sort((a, b) => a.t - b.t || a.lane - b.lane);
  say('已将所有音符吸附到网格', 'ok');
}

function shiftAll(deltaMs: number) {
  notes.value = notes.value.map((n) => ({ ...n, t: Math.max(0, n.t + deltaMs) }));
  say(`所有音符整体平移 ${deltaMs > 0 ? '+' : ''}${deltaMs}ms`, 'ok');
}

/* --------------------------------- pointer -------------------------------- */

function regionOf(y: number): 'overview' | 'ruler' | 'wave' | 'grid' {
  if (y < OVERVIEW_H) return 'overview';
  if (y < OVERVIEW_H + RULER_H) return 'ruler';
  if (y < gridTop) return 'wave';
  return 'grid';
}

function onPointerDown(ev: PointerEvent) {
  const el = canvasEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const region = regionOf(y);

  if (region === 'overview') {
    const total = meta.duration || audio.durationMs || 1;
    seekTo((x / rect.width) * total);
    return;
  }
  if (region === 'ruler' || region === 'wave') {
    seekTo(timeOfX(x));
    return;
  }

  const lane = clamp(Math.floor((y - gridTop) / LANE_H), 0, meta.keyMode - 1);
  const t = timeOfX(x);
  el.setPointerCapture(ev.pointerId);

  if (tool.value === 'erase' || ev.button === 2 || ev.shiftKey) {
    const idx = noteAt(t, lane);
    if (idx >= 0) {
      notes.value.splice(idx, 1);
      selected.value = null;
    }
    return;
  }

  let idx = noteAt(t, lane);
  if (idx < 0) idx = addNote(t, lane);
  selected.value = idx;

  const n = notes.value[idx];
  const nearEnd = n.type !== 'tap' && Math.abs(t - (n.t + (n.d ?? 0))) < 14 / zoom.value + 16;
  drag = {
    mode: nearEnd ? (n.type === 'slide' ? 'slide' : 'resize') : 'move',
    index: idx,
    startT: n.t,
    startLane: n.lane,
    grabOffset: t - n.t,
  };
}

function onPointerMove(ev: PointerEvent) {
  const el = canvasEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  if (!drag) return;

  const t = timeOfX(x);
  const n = notes.value[drag.index];
  if (!n) return;

  if (drag.mode === 'move') {
    const lane = clamp(Math.floor((y - gridTop) / LANE_H), 0, meta.keyMode - 1);
    n.t = snap(t - drag.grabOffset);
    if (n.type === 'slide' && n.toLane !== undefined) {
      const shift = lane - n.lane;
      n.toLane = clamp(n.toLane + shift, 0, meta.keyMode - 1);
    }
    n.lane = lane;
  } else if (drag.mode === 'resize') {
    n.d = Math.max(stepMs.value * 0.5, snap(t) - n.t);
  } else {
    const lane = clamp(Math.floor((y - gridTop) / LANE_H), 0, meta.keyMode - 1);
    n.d = Math.max(60, snap(t) - n.t);
    n.toLane = lane === n.lane ? clamp(lane + 1, 0, meta.keyMode - 1) : lane;
  }
}

function onPointerUp() {
  if (drag) {
    notes.value.sort((a, b) => a.t - b.t || a.lane - b.lane);
    selected.value = null;
    drag = null;
  }
}

function onWheel(ev: WheelEvent) {
  ev.preventDefault();
  const el = canvasEl.value;
  if (!el) return;
  if (ev.ctrlKey || ev.metaKey) {
    const rect = el.getBoundingClientRect();
    const anchor = timeOfX(ev.clientX - rect.left);
    zoom.value = clamp(zoom.value * (ev.deltaY < 0 ? 1.18 : 1 / 1.18), 0.015, 3);
    scrollMs.value = Math.max(0, anchor - (ev.clientX - rect.left) / zoom.value);
  } else {
    scrollMs.value = Math.max(0, scrollMs.value + (ev.deltaY + ev.deltaX) / zoom.value * 0.6);
  }
}

function onKey(ev: KeyboardEvent) {
  const target = ev.target as HTMLElement | null;
  if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
  if (ev.key === ' ') {
    ev.preventDefault();
    togglePlay();
  } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
    ev.preventDefault();
    deleteSelected();
  } else if (ev.key === '1') tool.value = 'tap';
  else if (ev.key === '2') tool.value = 'hold';
  else if (ev.key === '3') tool.value = 'slide';
  else if (ev.key === '4') tool.value = 'erase';
  else if (ev.key === 'ArrowLeft') seekTo(playhead.value - beatMs.value);
  else if (ev.key === 'ArrowRight') seekTo(playhead.value + beatMs.value);
}

/* ---------------------------------- render -------------------------------- */

function resize() {
  const el = canvasEl.value;
  if (!el) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = el.clientWidth;
  const h = canvasCssHeight.value;
  el.width = Math.max(2, Math.round(w * dpr));
  el.height = Math.max(2, Math.round(h * dpr));
  el.style.height = `${h}px`;
}

function draw() {
  const el = canvasEl.value;
  if (!el || !ctx) return;
  const w = el.clientWidth;
  const total = meta.duration || audio.durationMs || 1;

  if (audio.isPlaying) {
    playhead.value = audio.positionMs();
    ensureVisible(playhead.value);
    if (previewHits.value) {
      const from = lastPreviewTime;
      const to = playhead.value;
      if (to > from) {
        for (const n of notes.value) {
          if (n.t > from && n.t <= to) audio.hitsound(n.type);
          if (n.t > to) break;
        }
      }
      lastPreviewTime = to;
    }
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, canvasCssHeight.value);

  drawOverview(ctx, w, total);
  drawRuler(ctx, w);
  drawWaveform(ctx, w);
  drawGrid(ctx, w);
  drawNotes(ctx, w);
  drawPlayhead(ctx, w);
}

function drawOverview(c: CanvasRenderingContext2D, w: number, total: number) {
  c.fillStyle = 'rgba(8,11,26,0.9)';
  c.fillRect(0, 0, w, OVERVIEW_H);
  const peaks = analysis.value?.peaks;
  if (peaks) {
    c.fillStyle = 'rgba(69,224,255,0.5)';
    const n = peaks.max.length;
    for (let x = 0; x < w; x++) {
      const i = Math.floor((x / w) * n);
      const hi = peaks.max[i] ?? 0;
      const lo = peaks.min[i] ?? 0;
      const mid = OVERVIEW_H / 2;
      const top = mid - hi * mid * 0.92;
      const bot = mid - lo * mid * 0.92;
      c.fillRect(x, top, 1, Math.max(1, bot - top));
    }
  }
  // Note density strip
  if (notes.value.length) {
    c.fillStyle = 'rgba(255,215,106,0.55)';
    for (const n of notes.value) {
      const x = (n.t / total) * w;
      c.fillRect(x, OVERVIEW_H - 5, 1, 4);
    }
  }
  // Viewport window
  const spanMs = w / zoom.value;
  const vx = (scrollMs.value / total) * w;
  const vw = Math.max(3, (spanMs / total) * w);
  c.strokeStyle = 'rgba(255,255,255,0.65)';
  c.lineWidth = 1;
  c.strokeRect(vx, 0.5, vw, OVERVIEW_H - 1);
  c.fillStyle = 'rgba(255,255,255,0.08)';
  c.fillRect(vx, 0, vw, OVERVIEW_H);
  // Playhead
  c.fillStyle = 'var(--red)';
  c.fillStyle = '#ff6b86';
  c.fillRect((playhead.value / total) * w, 0, 1.5, OVERVIEW_H);
}

function eachGridLine(w: number, cb: (t: number, x: number, kind: 'bar' | 'beat' | 'sub') => void) {
  const step = stepMs.value;
  const first = Math.floor((scrollMs.value - meta.offset) / step) * step + meta.offset;
  const spanMs = w / zoom.value;
  const maxLines = 4000;
  let count = 0;
  for (let t = first; t <= scrollMs.value + spanMs && count < maxLines; t += step, count++) {
    if (t < -step) continue;
    const x = (t - scrollMs.value) * zoom.value;
    const beatIdx = (t - meta.offset) / beatMs.value;
    const nearInt = Math.abs(beatIdx - Math.round(beatIdx)) < 1e-6;
    const kind = nearInt ? (Math.round(beatIdx) % 4 === 0 ? 'bar' : 'beat') : 'sub';
    cb(t, x, kind);
  }
}

function drawRuler(c: CanvasRenderingContext2D, w: number) {
  const y0 = OVERVIEW_H;
  c.fillStyle = 'rgba(6,9,22,0.95)';
  c.fillRect(0, y0, w, RULER_H);
  c.font = '10px ui-monospace, Consolas, monospace';
  c.textBaseline = 'middle';
  eachGridLine(w, (t, x, kind) => {
    if (kind !== 'bar') return;
    const bar = Math.round((t - meta.offset) / beatMs.value / 4) + 1;
    c.fillStyle = 'rgba(255,255,255,0.28)';
    c.fillRect(x, y0, 1, RULER_H);
    c.fillStyle = 'rgba(180,200,240,0.75)';
    c.fillText(String(bar), x + 4, y0 + RULER_H / 2);
  });
  c.strokeStyle = 'rgba(255,255,255,0.12)';
  c.beginPath();
  c.moveTo(0, y0 + RULER_H - 0.5);
  c.lineTo(w, y0 + RULER_H - 0.5);
  c.stroke();
}

function drawWaveform(c: CanvasRenderingContext2D, w: number) {
  const y0 = OVERVIEW_H + RULER_H;
  c.fillStyle = 'rgba(5,8,20,0.9)';
  c.fillRect(0, y0, w, WAVE_H);
  const peaks = analysis.value?.peaks;
  const mid = y0 + WAVE_H / 2;
  if (!peaks) {
    c.fillStyle = 'rgba(150,170,210,0.35)';
    c.font = '12px sans-serif';
    c.fillText('载入音频后显示波形', 12, mid);
    return;
  }
  const msPer = peaks.msPerBucket;
  c.fillStyle = 'rgba(69,224,255,0.62)';
  for (let x = 0; x < w; x++) {
    const t0 = timeOfX(x);
    const t1 = timeOfX(x + 1);
    const i0 = Math.max(0, Math.floor(t0 / msPer));
    const i1 = Math.min(peaks.max.length - 1, Math.max(i0, Math.floor(t1 / msPer)));
    let hi = 0;
    let lo = 0;
    for (let i = i0; i <= i1; i++) {
      if (peaks.max[i] > hi) hi = peaks.max[i];
      if (peaks.min[i] < lo) lo = peaks.min[i];
    }
    const top = mid - hi * (WAVE_H / 2) * 0.94;
    const bot = mid - lo * (WAVE_H / 2) * 0.94;
    c.fillRect(x, top, 1, Math.max(1, bot - top));
  }
  // Detected onsets as tick marks under the waveform.
  const onsets = analysis.value?.onsets;
  if (onsets) {
    const spanMs = w / zoom.value;
    for (const o of onsets) {
      if (o.t < scrollMs.value - 50 || o.t > scrollMs.value + spanMs + 50) continue;
      const x = (o.t - scrollMs.value) * zoom.value;
      c.fillStyle = `rgba(255,215,106,${0.25 + o.strength * 0.6})`;
      c.fillRect(x, y0 + WAVE_H - 10 - o.strength * 14, 1.5, 10 + o.strength * 14);
    }
  }
}

function drawGrid(c: CanvasRenderingContext2D, w: number) {
  const h = meta.keyMode * LANE_H;
  for (let lane = 0; lane < meta.keyMode; lane++) {
    const y = gridTop + lane * LANE_H;
    const hue = laneHue(lane, meta.keyMode);
    c.fillStyle = lane % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(255,255,255,0.045)';
    c.fillRect(0, y, w, LANE_H);
    c.fillStyle = `hsla(${hue},70%,60%,0.1)`;
    c.fillRect(0, y, 3, LANE_H);
  }
  eachGridLine(w, (_t, x, kind) => {
    c.fillStyle =
      kind === 'bar' ? 'rgba(255,255,255,0.24)' : kind === 'beat' ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)';
    c.fillRect(x, gridTop, kind === 'bar' ? 1.4 : 1, h);
  });
  c.strokeStyle = 'rgba(255,255,255,0.1)';
  for (let lane = 0; lane <= meta.keyMode; lane++) {
    const y = gridTop + lane * LANE_H + 0.5;
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
}

function drawNotes(c: CanvasRenderingContext2D, w: number) {
  const spanMs = w / zoom.value;
  const from = scrollMs.value - 4000;
  const to = scrollMs.value + spanMs + 200;
  for (let i = 0; i < notes.value.length; i++) {
    const n = notes.value[i];
    const end = n.t + (n.d ?? 0);
    if (end < from || n.t > to) continue;
    const x = (n.t - scrollMs.value) * zoom.value;
    const y = gridTop + n.lane * LANE_H;
    const hue = laneHue(n.lane, meta.keyMode);
    const sel = selected.value === i;

    if (n.type === 'hold') {
      const wpx = Math.max(4, (n.d ?? 0) * zoom.value);
      c.fillStyle = `hsla(${hue},92%,58%,0.32)`;
      c.fillRect(x, y + 5, wpx, LANE_H - 10);
      c.strokeStyle = `hsla(${hue},95%,72%,0.85)`;
      c.lineWidth = sel ? 2 : 1;
      c.strokeRect(x, y + 5, wpx, LANE_H - 10);
    } else if (n.type === 'slide') {
      const wpx = Math.max(6, (n.d ?? 0) * zoom.value);
      const toY = gridTop + (n.toLane ?? n.lane) * LANE_H + LANE_H / 2;
      c.strokeStyle = `hsla(${hue},95%,68%,0.9)`;
      c.lineWidth = sel ? 3 : 2;
      c.beginPath();
      c.moveTo(x + 4, y + LANE_H / 2);
      c.lineTo(x + wpx, toY);
      c.stroke();
      c.fillStyle = `hsla(${hue},95%,70%,0.8)`;
      c.beginPath();
      c.arc(x + wpx, toY, 4, 0, Math.PI * 2);
      c.fill();
    }

    // Head
    const hw = Math.max(7, Math.min(18, 0.06 / zoom.value + 9));
    c.fillStyle = `hsla(${hue},96%,${sel ? 84 : 66}%,1)`;
    c.fillRect(x - 1, y + 6, hw, LANE_H - 12);
    if (sel) {
      c.strokeStyle = '#fff';
      c.lineWidth = 1.5;
      c.strokeRect(x - 3, y + 4, hw + 4, LANE_H - 8);
    }
  }
}

function drawPlayhead(c: CanvasRenderingContext2D, w: number) {
  const x = (playhead.value - scrollMs.value) * zoom.value;
  if (x < -2 || x > w + 2) return;
  c.fillStyle = '#ff6b86';
  c.fillRect(x, OVERVIEW_H, 1.5, canvasCssHeight.value - OVERVIEW_H);
  c.beginPath();
  c.moveTo(x - 5, OVERVIEW_H);
  c.lineTo(x + 5, OVERVIEW_H);
  c.lineTo(x, OVERVIEW_H + 7);
  c.closePath();
  c.fill();
}

function loop() {
  raf = requestAnimationFrame(loop);
  draw();
}

/* -------------------------------- lifecycle ------------------------------- */

onMounted(async () => {
  ctx = canvasEl.value?.getContext('2d') ?? null;
  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('keydown', onKey);
  raf = requestAnimationFrame(loop);
  const id = route.params.id as string | undefined;
  if (id) await loadExistingChart(id);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('resize', resize);
  window.removeEventListener('keydown', onKey);
  audio.stop();
});

watch(() => meta.keyMode, () => {
  // Drop notes that no longer have a lane.
  notes.value = notes.value
    .filter((n) => n.lane < meta.keyMode && (n.toLane ?? 0) < meta.keyMode)
    .map((n) => ({ ...n }));
  resize();
});

const fmt = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 100)).padStart(2, '0')}`;
};
const selectedNote = computed(() => (selected.value !== null ? notes.value[selected.value] : null));
</script>

<template>
  <div class="editor">
    <!-- ------------------------------ top bar ------------------------------ -->
    <div class="bar nb-panel">
      <div class="group">
        <span class="nb-label">音频</span>
        <label class="nb-btn sm">
          选择 MP3 / WAV
          <input
            type="file"
            accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac"
            hidden
            @change="(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) loadFile(f); }"
          />
        </label>
        <button
          v-for="(t, id) in BUILTIN_TRACKS"
          :key="id"
          class="nb-btn sm ghost"
          :disabled="busy"
          @click="loadBuiltin(id)"
        >
          {{ t.title }}
        </button>
      </div>

      <div class="group">
        <span class="nb-label">自动生成</span>
        <select v-model="genDifficulty" class="nb-select sm">
          <option v-for="(p, k) in DIFFICULTY_PRESETS" :key="k" :value="k">
            {{ p.name }} · {{ p.maxNps }} NPS
          </option>
        </select>
        <label class="slider">
          灵敏度 <b class="mono">{{ genSensitivity.toFixed(2) }}</b>
          <input v-model.number="genSensitivity" class="nb-range" type="range" min="0" max="1" step="0.05" />
        </label>
        <button class="nb-btn sm primary" :disabled="busy || !hasAudio" @click="generate()">生成谱面</button>
        <button class="nb-btn sm ghost" :disabled="busy || !hasAudio" @click="reanalyze()">重新分析</button>
      </div>

      <div class="group toggles">
        <label><input v-model="genOptions.holds" type="checkbox" /> 长按</label>
        <label><input v-model="genOptions.slides" type="checkbox" /> 滑键</label>
        <label><input v-model="genOptions.chords" type="checkbox" /> 同时按</label>
        <label><input v-model="genOptions.snap" type="checkbox" /> 生成时吸附</label>
      </div>
    </div>

    <!-- ------------------------------ meta bar ----------------------------- -->
    <div class="bar nb-panel">
      <label class="f"><span class="nb-label">标题</span><input v-model="meta.title" class="nb-input sm" /></label>
      <label class="f"><span class="nb-label">曲师</span><input v-model="meta.artist" class="nb-input sm" /></label>
      <label class="f s"><span class="nb-label">难度名</span><input v-model="meta.difficulty" class="nb-input sm" /></label>
      <label class="f xs"><span class="nb-label">等级</span><input v-model.number="meta.level" class="nb-input sm" type="number" min="1" max="30" /></label>
      <label class="f xs">
        <span class="nb-label">键数</span>
        <select v-model.number="meta.keyMode" class="nb-select sm">
          <option v-for="k in KEY_MODES" :key="k" :value="k">{{ k }}K</option>
        </select>
      </label>
      <label class="f xs"><span class="nb-label">BPM</span><input v-model.number="meta.bpm" class="nb-input sm" type="number" step="0.01" /></label>
      <label class="f xs"><span class="nb-label">偏移 ms</span><input v-model.number="meta.offset" class="nb-input sm" type="number" step="1" /></label>
      <label class="f xs"><span class="nb-label">OD</span><input v-model.number="meta.od" class="nb-input sm" type="number" min="0" max="10" step="0.5" /></label>
      <button class="nb-btn sm ghost" :disabled="!analysis" @click="detectBpm()">检测 BPM</button>
      <label class="chk"><input v-model="meta.isPublic" type="checkbox" /> 公开</label>
    </div>

    <!-- ------------------------------- toolbar ---------------------------- -->
    <div class="bar nb-panel">
      <div class="group">
        <span class="nb-label">工具</span>
        <button class="nb-btn sm" :class="{ on: tool === 'tap' }" @click="tool = 'tap'">单点 (1)</button>
        <button class="nb-btn sm" :class="{ on: tool === 'hold' }" @click="tool = 'hold'">长按 (2)</button>
        <button class="nb-btn sm" :class="{ on: tool === 'slide' }" @click="tool = 'slide'">滑键 (3)</button>
        <button class="nb-btn sm" :class="{ on: tool === 'erase' }" @click="tool = 'erase'">删除 (4)</button>
      </div>
      <div class="group">
        <span class="nb-label">吸附</span>
        <label class="chk"><input v-model="snapEnabled" type="checkbox" /> 开</label>
        <select v-model.number="snapDivisor" class="nb-select sm">
          <option v-for="d in [1, 2, 3, 4, 6, 8, 12, 16]" :key="d" :value="d">1/{{ d }} 拍</option>
        </select>
        <button class="nb-btn sm ghost" @click="quantizeAll()">全部对齐</button>
      </div>
      <div class="group">
        <span class="nb-label">整体平移</span>
        <button class="nb-btn sm ghost" @click="shiftAll(-10)">-10ms</button>
        <button class="nb-btn sm ghost" @click="shiftAll(10)">+10ms</button>
      </div>
      <div class="group">
        <span class="nb-label">播放</span>
        <button class="nb-btn sm" :disabled="!hasAudio" @click="togglePlay()">
          {{ audio.isPlaying ? '暂停' : '播放' }} (Space)
        </button>
        <label class="chk"><input v-model="previewHits" type="checkbox" /> 音符试听</label>
        <span class="time mono">{{ fmt(playhead) }} / {{ fmt(meta.duration) }}</span>
      </div>
      <div class="group grow-end">
        <button class="nb-btn sm primary" :disabled="!hasAudio || !notes.length" @click="playNow()">立即游玩</button>
        <button class="nb-btn sm" :disabled="busy" @click="save()">
          {{ editingId ? '更新到服务器' : '保存到服务器' }}
        </button>
        <button class="nb-btn sm ghost" @click="exportJson()">导出 JSON</button>
        <label class="nb-btn sm ghost">
          导入 JSON
          <input
            type="file"
            accept="application/json,.json"
            hidden
            @change="(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) importJson(f); }"
          />
        </label>
        <button class="nb-btn sm danger" @click="clearAll()">清空</button>
      </div>
    </div>

    <!-- ------------------------------- status ----------------------------- -->
    <div v-if="busy || status" class="status nb-panel" :class="statusKind">
      <span v-if="busy" class="nb-spinner" />
      <span v-if="busy" class="mono">{{ progressLabel }} {{ Math.round(progress * 100) }}%</span>
      <span v-if="status">{{ status }}</span>
      <div v-if="busy" class="pbar"><i :style="{ width: `${progress * 100}%` }" /></div>
    </div>

    <!-- ------------------------------- canvas ----------------------------- -->
    <div ref="wrapEl" class="canvas-wrap nb-panel">
      <canvas
        ref="canvasEl"
        class="grid"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @wheel="onWheel"
        @contextmenu.prevent
      />
      <div class="legend">
        <span>拖动音符移动 · 拖右端改长度 / 滑键终点 · Shift 或右键删除 · Ctrl+滚轮缩放 · 滚轮横向滚动</span>
      </div>
    </div>

    <!-- ------------------------------- footer ----------------------------- -->
    <div class="bar nb-panel foot">
      <div class="stats">
        <div><span class="nb-label">总数</span><b class="mono">{{ stats.total }}</b></div>
        <div><span class="nb-label">单点</span><b class="mono">{{ stats.tap }}</b></div>
        <div><span class="nb-label">长按</span><b class="mono">{{ stats.hold }}</b></div>
        <div><span class="nb-label">滑键</span><b class="mono">{{ stats.slide }}</b></div>
        <div><span class="nb-label">平均 NPS</span><b class="mono">{{ stats.nps }}</b></div>
        <div><span class="nb-label">峰值 NPS</span><b class="mono">{{ stats.peakNps }}</b></div>
        <div v-if="analysis"><span class="nb-label">Onset</span><b class="mono">{{ analysis.onsets.length }}</b></div>
      </div>

      <div v-if="selectedNote" class="sel">
        <span class="nb-label">选中音符</span>
        <label>t<input v-model.number="selectedNote.t" class="nb-input sm" type="number" step="1" /></label>
        <label>轨<input v-model.number="selectedNote.lane" class="nb-input sm" type="number" :min="0" :max="meta.keyMode - 1" /></label>
        <label v-if="selectedNote.type !== 'tap'">时长<input v-model.number="selectedNote.d" class="nb-input sm" type="number" step="10" /></label>
        <label v-if="selectedNote.type === 'slide'">终点轨<input v-model.number="selectedNote.toLane" class="nb-input sm" type="number" :min="0" :max="meta.keyMode - 1" /></label>
        <button class="nb-btn sm danger" @click="deleteSelected()">删除 (Del)</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  max-width: 1680px;
  margin: 0 auto;
}

.bar {
  display: flex;
  align-items: flex-end;
  gap: 14px;
  padding: 10px 14px;
  flex-wrap: wrap;
}
.group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.group .nb-label {
  margin: 0 4px 0 0;
  align-self: center;
}
.grow-end {
  margin-left: auto;
}
.toggles {
  gap: 12px;
  font-size: 12px;
  color: var(--text-2);
}
.toggles label,
.chk {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}
.slider {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-2);
  min-width: 190px;
}
.slider .nb-range {
  flex: 1;
}

.f {
  display: flex;
  flex-direction: column;
  min-width: 130px;
  flex: 1;
}
.f.s {
  min-width: 96px;
  flex: 0 0 auto;
}
.f.xs {
  min-width: 74px;
  flex: 0 0 auto;
}
.nb-input.sm,
.nb-select.sm {
  padding: 6px 9px;
  border-radius: 8px;
  font-size: 12.5px;
}
.nb-btn.on {
  border-color: var(--cyan);
  color: var(--cyan);
  background: rgba(69, 224, 255, 0.14);
}
.time {
  font-size: 12px;
  color: var(--text-2);
  margin-left: 4px;
}

.status {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 14px;
  font-size: 12.5px;
  position: relative;
  overflow: hidden;
}
.status.error {
  color: var(--red);
  border-color: rgba(255, 107, 134, 0.4);
}
.status.ok {
  color: var(--green);
  border-color: rgba(107, 255, 176, 0.3);
}
.pbar {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  width: 100%;
  background: rgba(255, 255, 255, 0.08);
}
.pbar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--cyan), var(--magenta));
}

.canvas-wrap {
  padding: 8px;
  overflow: hidden;
}
.grid {
  display: block;
  width: 100%;
  cursor: crosshair;
  touch-action: none;
  border-radius: 8px;
}
.legend {
  padding: 7px 4px 2px;
  font-size: 11px;
  color: var(--text-3);
}

.foot {
  align-items: center;
}
.stats {
  display: flex;
  gap: 22px;
  flex-wrap: wrap;
}
.stats div {
  display: flex;
  flex-direction: column;
}
.stats b {
  font-size: 16px;
}
.sel {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  flex-wrap: wrap;
}
.sel label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-2);
}
.sel .nb-input {
  width: 84px;
}
</style>
