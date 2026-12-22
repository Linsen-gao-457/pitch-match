// Pure pitch logic: no DOM, no audio APIs, so it can be tested in Node.

export const MIN_MIDI = 36; // C2, 65 Hz
export const MAX_MIDI = 84; // C6, 1047 Hz
export const MIN_SPAN = 5; // semitones
export const TOLERANCE = 25; // cents
export const TEST_NOTES = 10;
export const PASS_SCORE = 8;

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const midiToFreq = (m) => 440 * 2 ** ((m - 69) / 12);
export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export function noteName(midi) {
  const m = Math.round(midi);
  return NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const F_MIN = 62; // a little beyond C2..C6 so flat/sharp edge notes still register
const F_MAX = 1110;
const WINDOW = 2048;

/** YIN pitch detection on the newest samples in buf. Returns Hz, or null if quiet or unclear. */
export function detectPitch(buf, sampleRate, { minRms = 0.004, threshold = 0.15 } = {}) {
  const maxTau = Math.ceil(sampleRate / F_MIN) + 1;
  const minTau = Math.floor(sampleRate / F_MAX);
  const start = buf.length - WINDOW - maxTau;
  if (start < 0) throw new Error('buffer too short for pitch detection');

  let mean = 0;
  for (let i = start; i < buf.length; i++) mean += buf[i];
  mean /= buf.length - start;
  let energy = 0;
  for (let i = start; i < buf.length; i++) energy += (buf[i] - mean) ** 2;
  if (Math.sqrt(energy / (buf.length - start)) < minRms) return null;

  // Cumulative mean normalised difference function.
  const d = new Float32Array(maxTau + 1);
  d[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = start, end = start + WINDOW; i < end; i++) {
      const x = buf[i] - buf[i + tau];
      sum += x * x;
    }
    running += sum;
    d[tau] = running ? (sum * tau) / running : 1;
  }

  for (let tau = minTau; tau < maxTau; tau++) {
    if (d[tau] >= threshold) continue;
    while (tau + 1 < maxTau && d[tau + 1] < d[tau]) tau++;
    const a = d[tau - 1], b = d[tau], c = d[tau + 1];
    const curve = a - 2 * b + c;
    const freq = sampleRate / (tau + (curve > 0 ? (a - c) / (2 * curve) : 0));
    return freq >= F_MIN && freq <= F_MAX ? freq : null;
  }
  return null;
}

/**
 * Finds the first steady hold. A stretch is steady when at least 90% of its
 * frames are within 50 cents of its median (the rest are detector glitches).
 */
export class HoldDetector {
  constructor(holdMs = 1000) {
    this.holdMs = holdMs;
    this.reset();
  }
  reset() {
    this.frames = [];
  }
  /** Feed one frame (midi may be null). Returns { progress 0..1, locked: midi | null }. */
  push(t, midi) {
    const f = this.frames;
    if (f.length && t - f[f.length - 1].t > 200) this.reset(); // breath or silence
    if (midi !== null) {
      this.frames.push({ t, midi });
      while (!this.#steady()) this.frames.shift();
    }
    const fr = this.frames;
    if (!fr.length) return { progress: 0, locked: null };
    const progress = Math.min(1, (fr[fr.length - 1].t - fr[0].t) / this.holdMs);
    return { progress, locked: progress >= 1 ? median(fr.map((x) => x.midi)) : null };
  }
  #steady() {
    const m = median(this.frames.map((x) => x.midi));
    const near = this.frames.filter((x) => Math.abs(x.midi - m) <= 0.5).length;
    return near >= this.frames.length * 0.9;
  }
}

/** Trim up to 2 semitones off each end, keeping at least MIN_SPAN. Null if too narrow. */
export function comfortableRange(lowest, highest) {
  const lo = Math.max(MIN_MIDI, Math.round(lowest));
  const hi = Math.min(MAX_MIDI, Math.round(highest));
  if (hi - lo < MIN_SPAN) return null;
  const trim = Math.min(2, Math.floor((hi - lo - MIN_SPAN) / 2));
  return { lo: lo + trim, hi: hi - trim };
}

/** Random notes in lo..hi with no immediate repeats. */
export function pickNotes(lo, hi, count, previous = null, rng = Math.random) {
  const out = [];
  while (out.length < count) {
    const n = lo + Math.floor(rng() * (hi - lo + 1));
    if (n !== previous) out.push((previous = n));
  }
  return out;
}

/** Score a sung pitch against a target. sung is null when no steady note was heard. */
export function judge(target, sung) {
  if (sung === null) return { target, sung, cents: null, pass: false, kind: 'none' };
  const cents = Math.round((sung - target) * 1000) / 10;
  const octaves = Math.round(cents / 1200);
  let kind = cents > 0 ? 'sharp' : 'flat';
  if (Math.abs(cents) <= TOLERANCE) kind = 'hit';
  else if (octaves !== 0 && Math.abs(cents - octaves * 1200) <= 50) kind = 'octave';
  return { target, sung, cents, pass: kind === 'hit', kind };
}

export function summarize(results) {
  const score = results.filter((r) => r.pass).length;
  // Only near misses say anything about a sharp or flat habit.
  const near = results.filter((r) => r.cents !== null && Math.abs(r.cents) <= 200);
  return {
    score,
    pass: score >= PASS_SCORE,
    tendency: near.length >= 3 ? Math.round(median(near.map((r) => r.cents))) : null,
  };
}
