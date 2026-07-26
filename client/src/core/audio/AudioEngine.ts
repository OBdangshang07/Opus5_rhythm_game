import { clamp } from '../types';
import { isBuiltin, renderBuiltinTrack, type SynthStage } from './synth';

export interface Spectrum {
  /** raw 0..255 magnitudes, analyser.frequencyBinCount long */
  bins: Uint8Array;
  /** normalised 0..1 band energies */
  low: number;
  mid: number;
  high: number;
  /** overall loudness 0..1 */
  level: number;
  /** 0..1 position of the spectral centroid */
  centroid: number;
}

/**
 * Single AudioContext owner.
 *
 * Timing contract: `positionMs()` is derived from `AudioContext.currentTime`, which is the
 * only clock in the browser guaranteed to be in the same timebase as what you hear.
 * `AudioClock` (below) smooths it against performance.now() so per-frame motion stays
 * jitter-free while never drifting away from the audio hardware.
 */
export class AudioEngine {
  readonly ctx: AudioContext;
  private readonly masterGain: GainNode;
  private readonly musicGain: GainNode;
  private readonly sfxGain: GainNode;
  private readonly analyser: AnalyserNode;
  /** fftSize 2048 -> 1024 magnitude bins. Sized inline so the element type stays concrete. */
  private readonly bins = new Uint8Array(1024);

  buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;

  /** ctx.currentTime at the moment playback started */
  private startedAtCtx = 0;
  /** buffer offset (seconds) playback started from */
  private startedAtOffset = 0;
  private playing = false;
  private pausedPosition = 0;
  private _rate = 1;

  private noise: AudioBuffer | null = null;

  constructor() {
    const Ctor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio API is not available in this browser');
    // 'interactive' keeps the output latency as small as the platform allows.
    this.ctx = new Ctor({ latencyHint: 'interactive' });

    this.masterGain = this.ctx.createGain();
    this.musicGain = this.ctx.createGain();
    this.sfxGain = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.72;
    this.analyser.minDecibels = -95;

    this.musicGain.connect(this.analyser);
    this.analyser.connect(this.masterGain);
    this.sfxGain.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    this.masterGain.gain.value = 0.9;
    this.musicGain.gain.value = 0.8;
    this.sfxGain.gain.value = 0.55;
  }

  /** Browsers require a user gesture before audio can start. */
  async unlock(): Promise<void> {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** Reported round-trip latency in ms (used as the default audio-offset suggestion). */
  get outputLatencyMs(): number {
    const anyCtx = this.ctx as AudioContext & { outputLatency?: number };
    const latency = (anyCtx.outputLatency ?? 0) + (this.ctx.baseLatency ?? 0);
    return Math.round(latency * 1000);
  }

  setVolumes(v: { master?: number; music?: number; hitsound?: number }): void {
    const now = this.ctx.currentTime;
    if (v.master !== undefined) this.masterGain.gain.setTargetAtTime(clamp(v.master, 0, 1), now, 0.02);
    if (v.music !== undefined) this.musicGain.gain.setTargetAtTime(clamp(v.music, 0, 1), now, 0.02);
    if (v.hitsound !== undefined) this.sfxGain.gain.setTargetAtTime(clamp(v.hitsound, 0, 1), now, 0.02);
  }

  /* --------------------------------- loading -------------------------------- */

  async loadUrl(
    url: string,
    onProgress?: (frac: number) => void,
    onStage?: (stage: SynthStage) => void,
  ): Promise<AudioBuffer> {
    if (isBuiltin(url)) {
      onProgress?.(0.15);
      // Rendering a minute of synth is not instant on a cold cache, so callers are told
      // which path they are on and can show an indeterminate progress state.
      const buf = await renderBuiltinTrack(url, this.ctx.sampleRate, onStage);
      onProgress?.(1);
      this.buffer = buf;
      return buf;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`failed to fetch audio (${res.status})`);

    const total = Number(res.headers.get('content-length') ?? 0);
    let bytes: Uint8Array;
    if (res.body && total > 0) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress?.(clamp(received / total, 0, 0.95));
      }
      bytes = new Uint8Array(received);
      let at = 0;
      for (const c of chunks) {
        bytes.set(c, at);
        at += c.length;
      }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    const buf = await this.decode(bytes.buffer as ArrayBuffer);
    onProgress?.(1);
    this.buffer = buf;
    return buf;
  }

  async loadFile(file: File, onProgress?: (frac: number) => void): Promise<AudioBuffer> {
    onProgress?.(0.2);
    const raw = await file.arrayBuffer();
    onProgress?.(0.6);
    const buf = await this.decode(raw);
    onProgress?.(1);
    this.buffer = buf;
    return buf;
  }

  /** decodeAudioData handles MP3 / WAV / OGG / M4A / FLAC via the platform decoder. */
  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    try {
      return await this.ctx.decodeAudioData(data.slice(0));
    } catch (err) {
      throw new Error(
        `could not decode this audio file — the browser rejected it (${(err as Error).message || 'unknown error'})`,
      );
    }
  }

  setBuffer(buf: AudioBuffer | null): void {
    this.stop();
    this.buffer = buf;
  }

  get durationMs(): number {
    return this.buffer ? this.buffer.duration * 1000 : 0;
  }

  /* -------------------------------- transport ------------------------------- */

  get rate(): number {
    return this._rate;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /**
   * Start playback from `offsetMs` in buffer time.
   * `whenCtx` lets callers schedule a start in the future (used by the multiplayer
   * countdown so both clients begin on the same absolute instant).
   */
  play(offsetMs = 0, rate = this._rate, whenCtx?: number): void {
    if (!this.buffer) throw new Error('no audio buffer loaded');
    this.stop();
    this._rate = rate;

    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = rate;
    src.connect(this.musicGain);

    const startAt = whenCtx ?? this.ctx.currentTime + 0.02;
    const offsetSec = clamp(offsetMs / 1000, 0, Math.max(0, this.buffer.duration - 0.001));
    src.start(startAt, offsetSec);

    this.source = src;
    this.startedAtCtx = startAt;
    this.startedAtOffset = offsetSec;
    this.playing = true;
    src.onended = () => {
      if (this.source === src) {
        this.playing = false;
        this.pausedPosition = this.durationMs;
      }
    };
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedPosition = this.positionMs();
    this.stop();
  }

  resume(): void {
    if (this.playing || !this.buffer) return;
    this.play(this.pausedPosition, this._rate);
  }

  stop(): void {
    if (this.source) {
      this.source.onended = null;
      try {
        this.source.stop();
      } catch {
        /* already stopped */
      }
      this.source.disconnect();
      this.source = null;
    }
    this.playing = false;
  }

  seek(ms: number): void {
    const target = clamp(ms, 0, this.durationMs);
    if (this.playing) this.play(target, this._rate);
    else this.pausedPosition = target;
  }

  setRate(rate: number): void {
    if (rate === this._rate) return;
    const pos = this.positionMs();
    this._rate = rate;
    if (this.playing) this.play(pos, rate);
    else this.pausedPosition = pos;
  }

  /** Current position in buffer (song) time, in milliseconds. */
  positionMs(): number {
    if (!this.playing) return this.pausedPosition;
    const elapsed = this.ctx.currentTime - this.startedAtCtx;
    // Before a scheduled start the source has not begun yet.
    if (elapsed < 0) return this.startedAtOffset * 1000 + elapsed * 1000 * this._rate;
    return (this.startedAtOffset + elapsed * this._rate) * 1000;
  }

  /* --------------------------------- analysis -------------------------------- */

  spectrum(): Spectrum {
    this.analyser.getByteFrequencyData(this.bins);
    const n = this.bins.length;
    const nyquist = this.ctx.sampleRate / 2;
    const binHz = nyquist / n;
    const idx = (hz: number) => clamp(Math.round(hz / binHz), 0, n - 1);

    const band = (from: number, to: number) => {
      const a = idx(from);
      const b = idx(to);
      let sum = 0;
      for (let i = a; i <= b; i++) sum += this.bins[i];
      return sum / Math.max(1, b - a + 1) / 255;
    };

    let weighted = 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      weighted += i * this.bins[i];
      total += this.bins[i];
    }

    const low = band(25, 160);
    const mid = band(160, 2000);
    const high = band(2000, 12000);
    return {
      bins: this.bins,
      low,
      mid,
      high,
      level: clamp(total / n / 255, 0, 1),
      centroid: total > 0 ? weighted / total / n : 0,
    };
  }

  /* -------------------------------- hit sounds ------------------------------- */

  private ensureNoise(): AudioBuffer {
    if (this.noise) return this.noise;
    const len = Math.floor(this.ctx.sampleRate * 0.25);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noise = buf;
    return buf;
  }

  /** Short synthesised keypress feedback. Free of any asset loading. */
  hitsound(kind: 'tap' | 'hold' | 'slide' | 'miss' = 'tap'): void {
    const t = this.ctx.currentTime;
    if (kind === 'miss') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(180, t);
      osc.frequency.exponentialRampToValueAtTime(70, t + 0.12);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.14);
      osc.connect(g).connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.16);
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = this.ensureNoise();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = kind === 'slide' ? 2600 : 4200;
    bp.Q.value = 1.1;
    const g = this.ctx.createGain();
    const dur = kind === 'slide' ? 0.06 : 0.035;
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    src.connect(bp).connect(g).connect(this.sfxGain);
    src.start(t, Math.random() * 0.1);
    src.stop(t + dur + 0.02);

    const tone = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    tone.type = 'triangle';
    tone.frequency.value = kind === 'slide' ? 660 : 880;
    tg.gain.setValueAtTime(0.16, t);
    tg.gain.exponentialRampToValueAtTime(0.0005, t + 0.05);
    tone.connect(tg).connect(this.sfxGain);
    tone.start(t);
    tone.stop(t + 0.06);
  }

  /** Metronome click used by the calibration screen; scheduled precisely. */
  clickAt(ctxTime: number, accent = false): void {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1600 : 1050;
    g.gain.setValueAtTime(0, ctxTime);
    g.gain.linearRampToValueAtTime(accent ? 0.35 : 0.22, ctxTime + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0004, ctxTime + 0.045);
    osc.connect(g).connect(this.sfxGain);
    osc.start(ctxTime);
    osc.stop(ctxTime + 0.06);
  }

  dispose(): void {
    this.stop();
    void this.ctx.close();
  }
}

/**
 * Drift-free, jitter-free song clock.
 *
 * AudioContext.currentTime only advances once per render quantum (~2.7 ms at 48 kHz),
 * so reading it directly makes note motion visibly step. We integrate performance.now()
 * between updates and continuously pull the estimate toward the audio clock, hard-resyncing
 * if they ever diverge by more than 60 ms (tab throttling, buffer underrun, seek).
 */
export class AudioClock {
  private estimate = 0;
  private lastPerf = 0;
  private primed = false;

  constructor(private readonly engine: AudioEngine) {}

  reset(positionMs = 0): void {
    this.estimate = positionMs;
    this.lastPerf = performance.now();
    this.primed = true;
  }

  /** Call once per frame, before reading `time`. */
  update(): number {
    const audio = this.engine.positionMs();
    const perf = performance.now();
    if (!this.primed) {
      this.estimate = audio;
      this.lastPerf = perf;
      this.primed = true;
      return this.estimate;
    }
    if (!this.engine.isPlaying) {
      this.estimate = audio;
      this.lastPerf = perf;
      return this.estimate;
    }
    this.estimate += (perf - this.lastPerf) * this.engine.rate;
    this.lastPerf = perf;

    const drift = audio - this.estimate;
    if (Math.abs(drift) > 60) this.estimate = audio;
    else this.estimate += drift * 0.1;
    return this.estimate;
  }

  get time(): number {
    return this.estimate;
  }

  /**
   * Song time for an arbitrary performance.now() timestamp — this is what makes
   * input judgement sub-frame accurate instead of quantised to the render loop.
   */
  timeAtPerf(perfMs: number): number {
    return this.estimate + (perfMs - this.lastPerf) * this.engine.rate;
  }
}
