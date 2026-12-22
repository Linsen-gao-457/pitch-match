import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../pitch.js';

function voice(freq, { sr = 48000, amps = [1, 0.7, 0.5, 0.3, 0.2, 0.1], noise = 0, gain = 0.1 } = {}) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  return Float32Array.from({ length: 4096 }, (_, i) =>
    gain * (amps.reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * freq * (k + 1) * i / sr + k), 0) + noise * rnd()));
}
const cents = (a, b) => 1200 * Math.log2(a / b);

for (const sr of [44100, 48000]) {
  for (const [label, opts] of [
    ['full voice', {}],
    ['weak fundamental', { amps: [0.1, 1, 0.8, 0.5, 0.3] }],
    ['near-pure tone', { amps: [1, 0.05] }],
    ['noisy', { noise: 0.15 }],
  ]) {
    test(`detects every note C2-C6 within 5 cents: ${label} @ ${sr}`, () => {
      for (let m = P.MIN_MIDI; m <= P.MAX_MIDI; m++) {
        const f = P.midiToFreq(m + 0.13);
        const got = P.detectPitch(voice(f, { sr, ...opts }), sr);
        assert.ok(got, `no pitch for ${P.noteName(m)}`);
        assert.ok(Math.abs(cents(got, f)) < 5, `${P.noteName(m)} off by ${cents(got, f)}`);
      }
    });
  }
}

test('ignores silence, very quiet sound and noise', () => {
  assert.equal(P.detectPitch(new Float32Array(4096), 48000), null);
  assert.equal(P.detectPitch(voice(220, { gain: 0.001 }), 48000), null);
  assert.equal(P.detectPitch(voice(220, { amps: [0], noise: 1 }), 48000), null);
});

test('note names', () => {
  assert.equal(P.noteName(60), 'C4');
  assert.equal(P.noteName(69), 'A4');
  assert.equal(P.noteName(35.6), 'C2');
});

function run(fn, ms, hold = new P.HoldDetector()) {
  for (let t = 0; t <= ms; t += 33) {
    const r = hold.push(t, fn(t));
    if (r.locked !== null) return { t, midi: r.locked };
  }
  return null;
}

test('locks a steady note after about 1 second', () => {
  const r = run(() => 60.1, 3000);
  assert.ok(r.t >= 1000 && r.t < 1100);
  assert.ok(Math.abs(r.midi - 60.1) < 1e-9);
});
test('vibrato locks at its centre', () => {
  const r = run((t) => 60 + 0.4 * Math.sin(2 * Math.PI * 5.5 * t / 1000), 3000);
  assert.ok(r && Math.abs(r.midi - 60) < 0.1);
});
test('a scoop into the note does not skew the result', () => {
  const r = run((t) => (t < 300 ? 57 + t / 100 : 60), 3000);
  assert.ok(Math.abs(r.midi - 60) < 0.02);
});
test('first hold wins even if the singer then corrects', () => {
  assert.ok(Math.abs(run((t) => (t < 1300 ? 59 : 60), 4000).midi - 59) < 0.01);
});
test('sliding, short notes and broken notes never lock', () => {
  assert.equal(run((t) => 50 + t / 300, 6000), null);
  assert.equal(run((t) => (t % 1200 < 800 ? 60 : null), 6000), null);
});
test('single-frame octave glitches do not break a hold', () => {
  const r = run((t) => (t === 33 * 15 ? 72 : 60), 3000);
  assert.ok(r.t < 1100);
});

test('judge: 25 cent boundary, direction, octave, silence', () => {
  assert.equal(P.judge(60, 60.25).pass, true);
  assert.equal(P.judge(60, 59.75).pass, true);
  assert.equal(P.judge(60, 60.26).kind, 'sharp');
  assert.equal(P.judge(60, 59.74).kind, 'flat');
  assert.deepEqual([P.judge(60, 48).kind, P.judge(60, 48).pass], ['octave', false]);
  assert.equal(P.judge(60, null).kind, 'none');
});

test('8 of 10 passes, 7 does not', () => {
  const make = (n) => Array.from({ length: 10 }, (_, i) => P.judge(60, i < n ? 60.1 : 61));
  assert.equal(P.summarize(make(8)).pass, true);
  assert.equal(P.summarize(make(7)).pass, false);
  assert.equal(P.summarize(make(8)).tendency, 10);
});

test('range trimming', () => {
  assert.deepEqual(P.comfortableRange(45, 64), { lo: 47, hi: 62 });
  assert.deepEqual(P.comfortableRange(50, 57), { lo: 51, hi: 56 });
  assert.deepEqual(P.comfortableRange(50, 55), { lo: 50, hi: 55 });
  assert.equal(P.comfortableRange(50, 54), null);
});

test('picked notes cover the range, stay inside it and never repeat back to back', () => {
  const n = P.pickNotes(50, 55, 2000, 52);
  assert.notEqual(n[0], 52);
  assert.deepEqual([...new Set(n)].sort(), [50, 51, 52, 53, 54, 55]);
  assert.ok(n.every((x, i) => i === 0 || x !== n[i - 1]));
});
