/**
 * Procedural demo tracks.
 *
 * The repository ships no audio binaries: the two built-in songs are rendered
 * offline with Web Audio the first time they are needed. BPM/bars here MUST match
 * server/src/db/seed.ts, otherwise the shipped charts would drift off the beat.
 */

export type TrackStyle = 'tutorial' | 'chill' | 'house' | 'synthwave' | 'dnb' | 'hardcore';

export interface BuiltinTrackSpec {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  bars: number;
  style: TrackStyle;
}

/** Ordered slowest → fastest; the song list shows them in this order. */
export const BUILTIN_TRACKS: Record<string, BuiltinTrackSpec> = {
  'builtin:first-steps': {
    id: 'builtin:first-steps',
    title: 'First Steps',
    artist: 'NeonBeat Audio Lab',
    bpm: 96,
    bars: 24,
    style: 'tutorial',
  },
  'builtin:crystal-rain': {
    id: 'builtin:crystal-rain',
    title: 'Crystal Rain',
    artist: 'NeonBeat Audio Lab',
    bpm: 112,
    bars: 32,
    style: 'chill',
  },
  'builtin:neon-pulse': {
    id: 'builtin:neon-pulse',
    title: 'Neon Pulse',
    artist: 'NeonBeat Audio Lab',
    bpm: 128,
    bars: 32,
    style: 'house',
  },
  'builtin:midnight-drive': {
    id: 'builtin:midnight-drive',
    title: 'Midnight Drive',
    artist: 'NeonBeat Audio Lab',
    bpm: 140,
    bars: 36,
    style: 'synthwave',
  },
  'builtin:hyper-circuit': {
    id: 'builtin:hyper-circuit',
    title: 'Hyper Circuit',
    artist: 'NeonBeat Audio Lab',
    bpm: 174,
    bars: 40,
    style: 'dnb',
  },
  'builtin:void-runner': {
    id: 'builtin:void-runner',
    title: 'Void Runner',
    artist: 'NeonBeat Audio Lab',
    bpm: 192,
    bars: 48,
    style: 'hardcore',
  },
};

export function isBuiltin(url: string): boolean {
  return url.startsWith('builtin:');
}

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

interface Chord {
  root: number;
  scale: number[];
}

/** One chord per bar, looping every four bars. Each style gets its own colour. */
const PROGRESSIONS: Record<TrackStyle, Chord[]> = {
  // Am – F – C – G: the friendliest possible loop for a first lesson.
  tutorial: [
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 29, scale: [0, 4, 5, 7, 11] },
    { root: 36, scale: [0, 4, 5, 7, 11] },
    { root: 31, scale: [0, 4, 5, 7, 10] },
  ],
  // Am7 – Dm7 – Fmaj7 – G: softer, jazzier voicings.
  chill: [
    { root: 33, scale: [0, 3, 7, 10, 14] },
    { root: 38, scale: [0, 3, 7, 10, 14] },
    { root: 29, scale: [0, 4, 7, 11, 14] },
    { root: 31, scale: [0, 4, 7, 9, 14] },
  ],
  house: [
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 29, scale: [0, 4, 5, 7, 11] },
    { root: 36, scale: [0, 4, 5, 7, 11] },
    { root: 31, scale: [0, 4, 5, 7, 10] },
  ],
  // Am – F – G – Em: the classic 80s retrowave turnaround.
  synthwave: [
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 29, scale: [0, 4, 5, 7, 11] },
    { root: 31, scale: [0, 4, 5, 7, 10] },
    { root: 28, scale: [0, 3, 5, 7, 10] },
  ],
  dnb: [
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 29, scale: [0, 4, 5, 7, 11] },
    { root: 36, scale: [0, 4, 5, 7, 11] },
    { root: 31, scale: [0, 4, 5, 7, 10] },
  ],
  // Am – Am – F – G, held long: relentless.
  hardcore: [
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 33, scale: [0, 3, 5, 7, 10] },
    { root: 29, scale: [0, 3, 5, 7, 10] },
    { root: 31, scale: [0, 3, 5, 7, 10] },
  ],
};

function noiseBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 0x2545f491;
  for (let i = 0; i < len; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
  }
  return buf;
}

/* ------------------------------ result caching ----------------------------- */

const CACHE_VERSION = 3;
const DB_NAME = 'neonbeat-audio';
const STORE = 'tracks';

interface CachedTrack {
  sampleRate: number;
  length: number;
  channels: Int16Array[];
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<CachedTrack | null> {
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as CachedTrack) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(db: IDBDatabase, key: string, value: CachedTrack): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      // A quota failure is not fatal — we just re-render next time.
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function toCached(buffer: AudioBuffer): CachedTrack {
  const channels: Int16Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = new Int16Array(src.length);
    // 16-bit is plenty for a synth demo and halves the stored size.
    for (let i = 0; i < src.length; i++) {
      const v = src[i] < -1 ? -1 : src[i] > 1 ? 1 : src[i];
      dst[i] = Math.round(v * 32767);
    }
    channels.push(dst);
  }
  return { sampleRate: buffer.sampleRate, length: buffer.length, channels };
}

function fromCached(cached: CachedTrack): AudioBuffer {
  const ctx = new OfflineAudioContext(cached.channels.length, cached.length, cached.sampleRate);
  const buffer = ctx.createBuffer(cached.channels.length, cached.length, cached.sampleRate);
  for (let c = 0; c < cached.channels.length; c++) {
    const src = cached.channels[c];
    const dst = buffer.getChannelData(c);
    for (let i = 0; i < src.length; i++) dst[i] = src[i] / 32767;
  }
  return buffer;
}

const memoryCache = new Map<string, Promise<AudioBuffer>>();

/**
 * Rendering a minute of synth takes real time, so the result is memoised in memory for
 * the session and persisted to IndexedDB across sessions. Any storage failure silently
 * falls back to re-rendering.
 */
export type SynthStage = 'cached' | 'rendering';

export function renderBuiltinTrack(
  id: string,
  sampleRate: number,
  onStage?: (stage: SynthStage) => void,
): Promise<AudioBuffer> {
  const key = `${id}@${sampleRate}@v${CACHE_VERSION}`;
  const hit = memoryCache.get(key);
  if (hit) {
    onStage?.('cached');
    return hit;
  }

  const job = (async () => {
    const db = await openDb();
    if (db) {
      const cached = await idbGet(db, key);
      if (cached && cached.length > 0) {
        try {
          const buffer = fromCached(cached);
          onStage?.('cached');
          return buffer;
        } catch {
          /* fall through to a fresh render */
        }
      }
    }
    onStage?.('rendering');
    const buffer = await render(id, sampleRate);
    if (db) void idbPut(db, key, toCached(buffer));
    return buffer;
  })();

  memoryCache.set(key, job);
  job.catch(() => memoryCache.delete(key));
  return job;
}

async function render(id: string, sampleRate: number): Promise<AudioBuffer> {
  const spec = BUILTIN_TRACKS[id];
  if (!spec) throw new Error(`unknown built-in track "${id}"`);

  const beat = 60 / spec.bpm;
  const bodySeconds = spec.bars * 4 * beat;
  const totalSeconds = bodySeconds + 1.2;
  const ctx = new OfflineAudioContext(2, Math.ceil(totalSeconds * sampleRate), sampleRate);

  const master = ctx.createGain();
  master.gain.value = 0.85;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 6;
  limiter.ratio.value = 8;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  master.connect(limiter).connect(ctx.destination);

  // Shared ambience send. A cross-coupled pair of delay lines rather than a ConvolverNode:
  // convolution reverb is by far the most expensive node type in an offline render, and for
  // a synth demo a Schroeder-style feedback delay is indistinguishable at a fraction of the cost.
  const revSend = ctx.createGain();
  revSend.gain.value = 0.34;
  const revDamp = ctx.createBiquadFilter();
  revDamp.type = 'lowpass';
  revDamp.frequency.value = 3400;
  const delayL = ctx.createDelay(1);
  const delayR = ctx.createDelay(1);
  delayL.delayTime.value = 0.137;
  delayR.delayTime.value = 0.211;
  const fbL = ctx.createGain();
  const fbR = ctx.createGain();
  fbL.gain.value = 0.44;
  fbR.gain.value = 0.38; // loop gain 0.17 — decays quickly, never runs away
  const panL = ctx.createStereoPanner();
  const panR = ctx.createStereoPanner();
  panL.pan.value = -0.65;
  panR.pan.value = 0.65;
  revSend.connect(revDamp);
  revDamp.connect(delayL);
  revDamp.connect(delayR);
  delayL.connect(fbL).connect(delayR);
  delayR.connect(fbR).connect(delayL);
  delayL.connect(panL).connect(master);
  delayR.connect(panR).connect(master);

  const noise = noiseBuffer(ctx, 2);

  /* ------------------------------- voices ------------------------------- */

  const kick = (t: number, gain = 1) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(44, t + 0.11);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.34);
    osc.connect(g).connect(master);
    osc.start(t);
    osc.stop(t + 0.4);

    // click transient
    const cl = ctx.createBufferSource();
    cl.buffer = noise;
    cl.playbackRate.value = 1;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.28 * gain, t);
    cg.gain.exponentialRampToValueAtTime(0.0005, t + 0.03);
    cl.connect(hp).connect(cg).connect(master);
    cl.start(t, Math.random());
    cl.stop(t + 0.05);
  };

  const hat = (t: number, gain = 0.22, open = false) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const g = ctx.createGain();
    const dur = open ? 0.18 : 0.045;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    src.connect(hp).connect(g).connect(master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.02);
  };

  const snare = (t: number, gain = 0.5) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1900;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.16);
    src.connect(bp).connect(g).connect(master);
    g.connect(revSend);
    src.start(t, Math.random());
    src.stop(t + 0.2);

    const body = ctx.createOscillator();
    const bg = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, t);
    body.frequency.exponentialRampToValueAtTime(150, t + 0.1);
    bg.gain.setValueAtTime(gain * 0.5, t);
    bg.gain.exponentialRampToValueAtTime(0.0005, t + 0.1);
    body.connect(bg).connect(master);
    body.start(t);
    body.stop(t + 0.12);
  };

  const bass = (t: number, note: number, dur: number, gain = 0.4) => {
    const osc = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.value = midi(note);
    sub.type = 'sine';
    sub.frequency.value = midi(note - 12);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(180, t);
    lp.frequency.linearRampToValueAtTime(950, t + 0.05);
    lp.frequency.exponentialRampToValueAtTime(240, t + dur);
    lp.Q.value = 6;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.setValueAtTime(gain, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0006, t + dur);
    osc.connect(lp);
    sub.connect(lp);
    lp.connect(g).connect(master);
    osc.start(t);
    sub.start(t);
    osc.stop(t + dur + 0.05);
    sub.stop(t + dur + 0.05);
  };

  const lead = (t: number, note: number, dur: number, gain = 0.16) => {
    const osc = ctx.createOscillator();
    const det = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = midi(note);
    det.type = 'sawtooth';
    det.frequency.value = midi(note) * 1.005;
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(5200, t);
    lp.frequency.exponentialRampToValueAtTime(1400, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    osc.connect(lp);
    det.connect(lp);
    lp.connect(g).connect(master);
    g.connect(revSend);
    osc.start(t);
    det.start(t);
    osc.stop(t + dur + 0.05);
    det.stop(t + dur + 0.05);
  };

  const pad = (t: number, notes: number[], dur: number, gain = 0.05) => {
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      osc.type = 'sawtooth';
      osc.frequency.value = midi(n) * (1 + (Math.random() - 0.5) * 0.006);
      lp.type = 'lowpass';
      lp.frequency.value = 2200;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + dur * 0.25);
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      osc.connect(lp).connect(g).connect(master);
      g.connect(revSend);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }
  };

  /* ------------------------------ arrangement ---------------------------- */

  let rng = 0x1f123bb5;
  const rand = () => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return ((rng >>> 0) % 100000) / 100000;
  };

  const progression = PROGRESSIONS[spec.style];

  for (let bar = 0; bar < spec.bars; bar++) {
    const barT = bar * 4 * beat;
    const chord = progression[bar % progression.length];
    const section = Math.floor(bar / 8);
    const dense = section >= 1;
    const full = section >= 2;

    const padGain = spec.style === 'chill' ? 0.075 : spec.style === 'tutorial' ? 0.05 : full ? 0.055 : 0.035;
    pad(barT, [chord.root + 12, chord.root + 12 + chord.scale[2], chord.root + 24], 4 * beat, padGain);

    switch (spec.style) {
      /* ------------------------------------------------------------------ *
       * Tutorial: every beat is a kick, nothing lands off the grid. A first
       * timer has to be able to hear exactly where the beat is.
       * ------------------------------------------------------------------ */
      case 'tutorial': {
        for (let b = 0; b < 4; b++) {
          kick(barT + b * beat, b === 0 ? 1 : 0.82);
          if (dense) hat(barT + b * beat + beat * 0.5, 0.13);
        }
        if (bar % 2 === 1) snare(barT + beat * 2, 0.34);
        bass(barT, chord.root, beat * 1.7, 0.34);
        bass(barT + beat * 2, chord.root + chord.scale[2], beat * 1.7, 0.3);
        // A slow, singable melody: one note every two beats.
        if (full) {
          for (let b = 0; b < 2; b++) {
            const deg = [0, 2, 4, 2][(bar * 2 + b) % 4];
            lead(barT + b * beat * 2, chord.root + 24 + chord.scale[deg], beat * 1.5, 0.13);
          }
        }
        break;
      }

      /* ------------------------------------------------------------------ *
       * Chill: soft two-step kick, brushed backbeat, sparse falling arpeggio.
       * ------------------------------------------------------------------ */
      case 'chill': {
        kick(barT, 0.8);
        kick(barT + beat * 2, 0.72);
        snare(barT + beat, 0.28);
        snare(barT + beat * 3, 0.28);
        for (let s = 0; s < 4; s++) hat(barT + s * beat + beat * 0.5, 0.09, s === 3);
        bass(barT, chord.root - 12, beat * 3.6, 0.3);
        if (dense) {
          for (let s = 0; s < 8; s++) {
            if (s % 2 === 1 && rand() < 0.5) continue;
            const deg = [4, 3, 2, 1, 0, 1, 2, 3][s];
            lead(barT + s * beat * 0.5, chord.root + 24 + chord.scale[deg % chord.scale.length], beat * 0.6, 0.1);
          }
        }
        break;
      }

      /* ------------------------------------------------------------------ *
       * House: four on the floor, offbeat open hats, walking bass.
       * ------------------------------------------------------------------ */
      case 'house': {
        for (let b = 0; b < 4; b++) {
          kick(barT + b * beat, b === 0 ? 1 : 0.9);
          hat(barT + b * beat + beat * 0.5, dense ? 0.24 : 0.16, b === 3 && dense);
          if (dense) hat(barT + b * beat + beat * 0.25, 0.09);
        }
        if (bar % 2 === 1) snare(barT + 2 * beat, 0.42);
        for (let b = 0; b < 8; b++) {
          if (!dense && b % 2 === 1) continue;
          const deg = [0, 0, 2, 0, 3, 0, 4, 2][b];
          bass(barT + b * beat * 0.5, chord.root + chord.scale[deg % chord.scale.length], beat * 0.44, 0.36);
        }
        if (full) {
          for (let s = 0; s < 8; s++) {
            if (rand() < 0.62) {
              const deg = Math.floor(rand() * chord.scale.length);
              lead(barT + s * beat * 0.5, chord.root + 24 + chord.scale[deg], beat * 0.45, 0.14);
            }
          }
        }
        break;
      }

      /* ------------------------------------------------------------------ *
       * Synthwave: gated backbeat, relentless straight-eighth bass, long lead.
       * ------------------------------------------------------------------ */
      case 'synthwave': {
        kick(barT, 1);
        kick(barT + beat * 2, 0.86);
        if (dense) kick(barT + beat * 3.5, 0.6);
        snare(barT + beat, 0.46);
        snare(barT + beat * 3, 0.46);
        for (let s = 0; s < 8; s++) hat(barT + s * beat * 0.5, s % 2 ? 0.18 : 0.1);
        for (let s = 0; s < 8; s++) {
          bass(barT + s * beat * 0.5, chord.root + (s % 4 === 3 ? chord.scale[2] : 0), beat * 0.42, 0.34);
        }
        if (dense) {
          // Held, singing lead — two notes per bar.
          const deg = [0, 4, 2, 3][bar % 4];
          lead(barT, chord.root + 24 + chord.scale[deg], beat * 1.8, 0.15);
          lead(barT + beat * 2, chord.root + 24 + chord.scale[(deg + 2) % chord.scale.length], beat * 1.8, 0.13);
        }
        break;
      }

      /* ------------------------------------------------------------------ *
       * Drum & bass: kick on 1 and 3.5, snare on 2 and 4, rolling hats.
       * ------------------------------------------------------------------ */
      case 'dnb': {
        kick(barT, 1);
        kick(barT + beat * 2.5, 0.85);
        snare(barT + beat, 0.5);
        snare(barT + beat * 3, 0.5);
        if (dense) snare(barT + beat * 3.75, 0.22);
        for (let s = 0; s < 8; s++) hat(barT + s * beat * 0.5 + beat * 0.25, s % 2 ? 0.1 : 0.2);
        bass(barT, chord.root, beat * 2.2, 0.42);
        bass(barT + beat * 2.5, chord.root + chord.scale[2], beat * 1.2, 0.36);
        if (full) {
          for (let s = 0; s < 16; s++) {
            if (rand() < 0.42) {
              const deg = Math.floor(rand() * chord.scale.length);
              lead(barT + s * beat * 0.25, chord.root + 24 + chord.scale[deg], beat * 0.22, 0.12);
            }
          }
        }
        break;
      }

      /* ------------------------------------------------------------------ *
       * Hardcore: kick on every beat plus offbeat stabs, 16th hats, snare rolls.
       * ------------------------------------------------------------------ */
      case 'hardcore': {
        for (let b = 0; b < 4; b++) {
          kick(barT + b * beat, 1);
          if (dense) kick(barT + b * beat + beat * 0.5, 0.62);
        }
        snare(barT + beat, 0.46);
        snare(barT + beat * 3, 0.46);
        if (full) for (let r = 0; r < 4; r++) snare(barT + beat * 3.5 + r * beat * 0.125, 0.16 + r * 0.05);
        for (let s = 0; s < 16; s++) hat(barT + s * beat * 0.25, s % 4 === 2 ? 0.19 : 0.075);
        for (let s = 0; s < 8; s++) {
          const deg = s % 4 === 0 ? 0 : s % 4 === 2 ? 2 : 0;
          bass(barT + s * beat * 0.5, chord.root - 12 + chord.scale[deg], beat * 0.4, 0.46);
        }
        if (dense) {
          for (let s = 0; s < 8; s++) {
            if (rand() < 0.7) {
              const deg = Math.floor(rand() * chord.scale.length);
              lead(barT + s * beat * 0.5, chord.root + 24 + chord.scale[deg], beat * 0.3, 0.13);
            }
          }
        }
        break;
      }
    }

    // Riser into every 8-bar section
    if (bar % 8 === 7) {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(400, barT);
      bp.frequency.exponentialRampToValueAtTime(9000, barT + 4 * beat);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, barT);
      g.gain.exponentialRampToValueAtTime(0.2, barT + 4 * beat * 0.95);
      g.gain.exponentialRampToValueAtTime(0.001, barT + 4 * beat);
      src.connect(bp).connect(g).connect(master);
      g.connect(revSend);
      src.start(barT, 0);
      src.stop(barT + 4 * beat + 0.05);
    }
  }

  return ctx.startRendering();
}
