import { FFT, hannWindow } from '../audio/fft';
import { clamp } from '../types';

/* -------------------------------------------------------------------------- *
 *  Offline audio analysis: onset detection, tempo estimation, waveform peaks.
 *  Everything here works on a decoded AudioBuffer and never touches the DOM,
 *  so it can run behind a progress bar without blocking input for long.
 * -------------------------------------------------------------------------- */

export const FRAME_SIZE = 1024;
export const HOP_SIZE = 256;

export interface Onset {
  /** ms */
  t: number;
  /** normalised novelty at the peak, 0..1 */
  strength: number;
  /** normalised spectral centroid at the peak, 0..1 */
  centroid: number;
  /** per-band novelty (low / mid / high), each 0..1 */
  bands: [number, number, number];
}

export interface WaveformPeaks {
  min: Float32Array;
  max: Float32Array;
  /** ms covered by one bucket */
  msPerBucket: number;
}

export interface AudioAnalysis {
  durationMs: number;
  hopMs: number;
  /** onset novelty function, one value per STFT frame, normalised to 0..1 */
  novelty: Float32Array;
  /** short-term RMS per frame, normalised 0..1 */
  rms: Float32Array;
  /** spectral centroid per frame, normalised 0..1 */
  centroid: Float32Array;
  onsets: Onset[];
  bpm: number;
  /** ms position of the first detected beat */
  offsetMs: number;
  /** 0..1 confidence of the tempo estimate */
  bpmConfidence: number;
  peaks: WaveformPeaks;
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

function mixdown(buffer: AudioBuffer): Float32Array {
  const n = buffer.length;
  const out = new Float32Array(n);
  const chans = buffer.numberOfChannels;
  for (let c = 0; c < chans; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += data[i];
  }
  if (chans > 1) for (let i = 0; i < n; i++) out[i] /= chans;
  return out;
}

export function computePeaks(buffer: AudioBuffer, buckets = 8192): WaveformPeaks {
  const mono = mixdown(buffer);
  const n = mono.length;
  const per = Math.max(1, Math.floor(n / buckets));
  const count = Math.ceil(n / per);
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  for (let b = 0; b < count; b++) {
    const from = b * per;
    const to = Math.min(n, from + per);
    let lo = 1;
    let hi = -1;
    for (let i = from; i < to; i++) {
      const v = mono[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo > hi ? 0 : lo;
    max[b] = hi < lo ? 0 : hi;
  }
  return { min, max, msPerBucket: (per / buffer.sampleRate) * 1000 };
}

/**
 * Log-magnitude spectral flux onset detection with an adaptive median-ish threshold.
 *
 * Novelty is computed on a compressed spectrum (log(1 + λ|X|)), which is what makes the
 * detector respond to percussive transients in loud, already-compressed masters rather
 * than just tracking overall loudness. Band-split flux is kept per frame so lane
 * assignment can put kicks and hats in different places.
 */
export async function analyzeAudio(
  buffer: AudioBuffer,
  opts: { sensitivity?: number; onProgress?: (frac: number, label: string) => void } = {},
): Promise<AudioAnalysis> {
  const sensitivity = clamp(opts.sensitivity ?? 0.5, 0, 1);
  const progress = opts.onProgress ?? (() => undefined);

  progress(0.02, 'mixing down');
  const mono = mixdown(buffer);
  const sr = buffer.sampleRate;
  const hopMs = (HOP_SIZE / sr) * 1000;
  const frames = Math.max(1, Math.floor((mono.length - FRAME_SIZE) / HOP_SIZE));

  const fft = new FFT(FRAME_SIZE);
  const win = hannWindow(FRAME_SIZE);
  const half = FRAME_SIZE >> 1;
  const mag = new Float32Array(half);
  const prev = new Float32Array(half);
  const re = new Float32Array(FRAME_SIZE);
  const im = new Float32Array(FRAME_SIZE);
  const frameBuf = new Float32Array(FRAME_SIZE);

  const novelty = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const centroid = new Float32Array(frames);
  const bandFlux: [Float32Array, Float32Array, Float32Array] = [
    new Float32Array(frames),
    new Float32Array(frames),
    new Float32Array(frames),
  ];

  const binHz = sr / FRAME_SIZE;
  const lowEnd = Math.max(1, Math.round(250 / binHz));
  const midEnd = Math.max(lowEnd + 1, Math.round(2500 / binHz));
  const LAMBDA = 24;

  progress(0.05, 'analysing spectrum');
  for (let f = 0; f < frames; f++) {
    const start = f * HOP_SIZE;
    frameBuf.set(mono.subarray(start, start + FRAME_SIZE));
    fft.magnitudes(frameBuf, win, mag, re, im);

    let flux = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let cWeighted = 0;
    let cTotal = 0;
    for (let k = 1; k < half; k++) {
      const cur = Math.log1p(LAMBDA * mag[k]);
      const d = cur - prev[k];
      prev[k] = cur;
      if (d > 0) {
        flux += d;
        if (k < lowEnd) b0 += d;
        else if (k < midEnd) b1 += d;
        else b2 += d;
      }
      cWeighted += k * mag[k];
      cTotal += mag[k];
    }
    novelty[f] = flux;
    bandFlux[0][f] = b0;
    bandFlux[1][f] = b1;
    bandFlux[2][f] = b2;
    centroid[f] = cTotal > 0 ? cWeighted / cTotal / half : 0;

    let energy = 0;
    for (let i = 0; i < FRAME_SIZE; i++) energy += frameBuf[i] * frameBuf[i];
    rms[f] = Math.sqrt(energy / FRAME_SIZE);

    if ((f & 511) === 0) {
      progress(0.05 + 0.6 * (f / frames), 'analysing spectrum');
      await yieldToUi();
    }
  }

  // Normalise everything to 0..1 for stable thresholds across masters.
  const normalise = (arr: Float32Array) => {
    let max = 0;
    for (const v of arr) if (v > max) max = v;
    if (max > 0) for (let i = 0; i < arr.length; i++) arr[i] /= max;
    return max;
  };
  normalise(novelty);
  normalise(rms);
  for (const b of bandFlux) normalise(b);

  progress(0.7, 'picking onsets');

  /* ---------------------------- adaptive peak picking --------------------------- */

  // Window ≈ ±90 ms of local context; multiplier falls as sensitivity rises.
  const win2 = Math.max(3, Math.round(90 / hopMs));
  const multiplier = 1.65 - sensitivity * 0.75;
  const floor = 0.055 - sensitivity * 0.035;
  const minGapFrames = Math.max(1, Math.round(52 / hopMs));

  const smooth = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f - 1);
    const b = Math.min(frames - 1, f + 1);
    smooth[f] = (novelty[a] + novelty[f] + novelty[b]) / 3;
  }

  const onsets: Onset[] = [];
  let lastPeak = -1e9;
  // Running-sum local mean, O(n).
  let sum = 0;
  for (let f = 0; f < Math.min(frames, win2 + 1); f++) sum += smooth[f];
  for (let f = 0; f < frames; f++) {
    const lo = Math.max(0, f - win2);
    const hi = Math.min(frames - 1, f + win2);
    if (f > 0) {
      const add = f + win2;
      const drop = f - win2 - 1;
      if (add < frames) sum += smooth[add];
      if (drop >= 0) sum -= smooth[drop];
    }
    const mean = sum / (hi - lo + 1);
    const threshold = mean * multiplier + floor;

    if (smooth[f] < threshold) continue;
    if (f > 0 && smooth[f] < smooth[f - 1]) continue;
    if (f + 1 < frames && smooth[f] < smooth[f + 1]) continue;
    if (f - lastPeak < minGapFrames) {
      // Keep the stronger of two peaks that are too close together.
      const last = onsets[onsets.length - 1];
      if (last && smooth[f] > last.strength) {
        last.t = f * hopMs;
        last.strength = smooth[f];
        last.centroid = centroid[f];
        last.bands = [bandFlux[0][f], bandFlux[1][f], bandFlux[2][f]];
        lastPeak = f;
      }
      continue;
    }
    onsets.push({
      t: f * hopMs,
      strength: smooth[f],
      centroid: centroid[f],
      bands: [bandFlux[0][f], bandFlux[1][f], bandFlux[2][f]],
    });
    lastPeak = f;
  }

  progress(0.85, 'estimating tempo');
  const tempo = estimateTempo(smooth, hopMs);

  progress(0.93, 'building waveform');
  const peaks = computePeaks(buffer);

  progress(1, 'done');
  return {
    durationMs: buffer.duration * 1000,
    hopMs,
    novelty: smooth,
    rms,
    centroid,
    onsets,
    bpm: tempo.bpm,
    offsetMs: tempo.offsetMs,
    bpmConfidence: tempo.confidence,
    peaks,
  };
}

/**
 * Tempo + downbeat phase from autocorrelation of the novelty curve.
 * Harmonic disambiguation prefers the candidate whose BPM sits in the musically
 * common 85–185 range, which stops 174 BPM tracks from being reported as 87.
 */
export function estimateTempo(
  novelty: Float32Array,
  hopMs: number,
): { bpm: number; offsetMs: number; confidence: number } {
  const n = novelty.length;
  if (n < 32) return { bpm: 120, offsetMs: 0, confidence: 0 };

  let mean = 0;
  for (const v of novelty) mean += v;
  mean /= n;
  const centered = new Float32Array(n);
  for (let i = 0; i < n; i++) centered[i] = Math.max(0, novelty[i] - mean);

  const minLag = Math.max(2, Math.round(60_000 / 220 / hopMs)); // 220 BPM
  const maxLag = Math.min(n - 2, Math.round(60_000 / 55 / hopMs)); // 55 BPM
  const acf = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += centered[i] * centered[i + lag];
    acf[lag] = s / (n - lag);
  }

  // Collect local maxima as candidates.
  const candidates: { lag: number; score: number }[] = [];
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1]) candidates.push({ lag, score: acf[lag] });
  }
  if (!candidates.length) return { bpm: 120, offsetMs: 0, confidence: 0 };

  // Reward periodicity that also holds at 2x and 4x the lag (real beats do).
  for (const c of candidates) {
    const h2 = acf[c.lag * 2] ?? 0;
    const h4 = acf[c.lag * 4] ?? 0;
    c.score = c.score * (1 + 0.5 * (h2 / (acf[c.lag] || 1)) + 0.25 * (h4 / (acf[c.lag] || 1)));
    const bpm = 60_000 / (c.lag * hopMs);
    // Preference curve centred on 135 BPM.
    const pref = Math.exp(-Math.pow(Math.log(bpm / 135), 2) / (2 * 0.34 * 0.34));
    c.score *= 0.35 + pref;
  }
  candidates.sort((a, b) => b.score - a.score);

  let best = candidates[0];
  let bpm = 60_000 / (best.lag * hopMs);
  // Fold obvious octave errors into the comfortable range.
  while (bpm < 85) bpm *= 2;
  while (bpm > 185) bpm /= 2;
  bpm = Math.round(bpm * 100) / 100;

  const periodFrames = 60_000 / bpm / hopMs;
  // Best downbeat phase: maximise novelty energy landing on beat positions.
  let bestPhase = 0;
  let bestPhaseScore = -1;
  const phaseSteps = Math.max(8, Math.round(periodFrames));
  for (let p = 0; p < phaseSteps; p++) {
    const phase = (p / phaseSteps) * periodFrames;
    let score = 0;
    for (let k = 0; ; k++) {
      const idx = Math.round(phase + k * periodFrames);
      if (idx >= n) break;
      score += novelty[idx];
      // Include neighbours so a ±1 frame error still counts.
      score += 0.5 * ((novelty[idx - 1] ?? 0) + (novelty[idx + 1] ?? 0));
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = phase;
    }
  }

  const total = candidates.reduce((s, c) => s + c.score, 0);
  const confidence = clamp(best.score / (total / Math.min(candidates.length, 6) || 1) / 3, 0, 1);

  return { bpm, offsetMs: Math.round(bestPhase * hopMs * 10) / 10, confidence };
}
