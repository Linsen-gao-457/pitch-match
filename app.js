import * as P from './pitch.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Saved data ----------
const KEY = 'pitch-match-v1';
let saved = { range: null, history: [] };
try {
  const s = JSON.parse(localStorage.getItem(KEY));
  if (s && Array.isArray(s.history)) saved = s;
} catch { /* unreadable or blocked storage: start fresh */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* private mode: keep in memory */ }
}

// ---------- Audio ----------
let audio = null; // { ctx, stream, analyser, buf }
let onFrame = null; // (timeMs, midi | null) => void
let tone = null;

function closeAudio() {
  stopTone();
  const a = audio;
  audio = null;
  if (!a) return;
  a.ctx.onstatechange = null;
  a.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  a.ctx.close().catch(() => {});
}

/** Must be called from a tap: iOS only starts audio on a user gesture. */
async function openAudio() {
  if (audio?.stream && audio.ctx.state === 'running') {
    audio.stream.getTracks().forEach((t) => { t.enabled = true; });
    return;
  }
  closeAudio();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
  if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
  const a = (audio = { ctx: new AudioContext() });
  a.ctx.resume();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  if (audio !== a) { // closed while the permission prompt was open
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('interrupted');
  }
  a.stream = stream;
  await a.ctx.resume();
  a.analyser = new AnalyserNode(a.ctx, { fftSize: 4096 });
  a.buf = new Float32Array(4096);
  // Safari only runs nodes that reach the output, so route through a muted gain.
  const mute = new GainNode(a.ctx, { gain: 0 });
  a.ctx.createMediaStreamSource(stream).connect(a.analyser).connect(mute).connect(a.ctx.destination);
  a.ctx.onstatechange = () => { if (a.ctx.state !== 'running') pause(); };
  stream.getAudioTracks()[0].onended = () => pause();
  let last = 0;
  const tick = () => {
    if (audio !== a) return;
    requestAnimationFrame(tick);
    const now = performance.now();
    if (!onFrame || now - last < 30) return;
    last = now;
    a.analyser.getFloatTimeDomainData(a.buf);
    const f = P.detectPitch(a.buf, a.ctx.sampleRate);
    onFrame(now, f === null ? null : P.freqToMidi(f));
  };
  requestAnimationFrame(tick);
}

function stopTone() {
  if (!tone) return;
  const { osc, gain, ctx } = tone;
  tone = null;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
  try { osc.stop(ctx.currentTime + 0.15); } catch { /* already stopped */ }
}

/** Plays a reference note; resolves once the room should be quiet again. */
async function playTone(midi) {
  stopTone();
  if (!audio) return;
  const { ctx } = audio;
  const LENGTH = 1.4;
  // Overtones keep low notes audible on a phone speaker.
  const imag = new Float32Array([0, 1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12, 0.08]);
  const osc = ctx.createOscillator();
  osc.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(imag.length), imag));
  osc.frequency.value = P.midiToFreq(midi);
  const gain = new GainNode(ctx, { gain: 0 });
  const t = ctx.currentTime;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.6, t + 0.04);
  gain.gain.setValueAtTime(0.6, t + LENGTH - 0.15);
  gain.gain.linearRampToValueAtTime(0, t + LENGTH);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + LENGTH);
  tone = { osc, gain, ctx };
  // Allow for the tail, output delay (Bluetooth) and the 4096-sample analysis buffer.
  await sleep(LENGTH * 1000 + 350 + (ctx.outputLatency || 0) * 1000);
}

// ---------- View ----------
function view({ field, mood = '', note = '', sub = '', title, text = '', count = '', buttons = [], home = true }) {
  for (const id of ['dial', 'keys', 'ring']) $(id).toggleAttribute('hidden', id !== field);
  $('field').className = mood;
  $('note').textContent = note;
  $('sub').textContent = sub;
  $('title').textContent = title;
  $('text').textContent = text;
  $('count').textContent = count;
  $('back').hidden = !home;
  $('extra').replaceChildren();
  $('buttons').replaceChildren(...buttons.map(([label, act, cls = '']) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = cls;
    if (act) b.onclick = act; else b.disabled = true;
    return b;
  }));
  if (field === 'dial') needle(0);
  if (field === 'ring') ring(0);
}

/** cents is relative to the dial centre; full scale is ±100. */
function needle(cents) {
  $('hand').style.transform = `rotate(${Math.max(-105, Math.min(105, cents)) * 0.55}deg)`;
}
function ring(p) {
  $('arc').setAttribute('stroke-dasharray', `${p * 100} 100`);
}
$('ticks').innerHTML = Array.from({ length: 21 }, (_, i) => (i - 10) * 10).map((c) => {
  const big = c === 0 || Math.abs(c) === 100 || Math.abs(c) === 50;
  return `<line x1="150" x2="150" y1="${big ? 14 : 22}" y2="34" stroke-width="${big ? 4 : 2}" transform="rotate(${c * 0.55} 150 160)"/>`;
}).join('') + `<path d="M${arcPoint(-25)}A134 134 0 0 1 ${arcPoint(25)}" fill="none" stroke-width="7"/>`;
function arcPoint(c) {
  const a = c * 0.55 * Math.PI / 180;
  return `${(150 + 118 * Math.sin(a)).toFixed(1)} ${(160 - 118 * Math.cos(a)).toFixed(1)}`;
}

function keyboard(lo, hi) {
  const inside = (m) => lo !== null && m >= lo && m <= hi;
  let whites = '', blacks = '', x = 0;
  for (let m = P.MIN_MIDI; m <= P.MAX_MIDI; m++) {
    const black = [1, 3, 6, 8, 10].includes(m % 12);
    const fill = inside(m) ? 'var(--needle)' : black ? '#17140c' : '#fff';
    if (black) blacks += `<rect x="${x - 3}" y="0" width="6" height="52" fill="${fill}" stroke="#17140c"/>`;
    else { whites += `<rect x="${x}" y="0" width="10" height="84" fill="${fill}" stroke="#17140c"/>`; x += 10; }
  }
  $('keys').innerHTML = whites + blacks;
}

// ---------- Flow control ----------
// Every screen takes a new token; async work from an older screen sees a stale token and stops.
let token = 0;
let resume = null; // restarts the current screen after an interruption
function enter(resumeWith) {
  onFrame = null;
  stopTone();
  resume = resumeWith;
  return ++token;
}

async function withAudio(next) {
  const t = enter(null);
  try {
    await openAudio();
  } catch (e) {
    closeAudio();
    if (t === token) micProblem(e, next);
    return;
  }
  if (t === token) next();
}

function micProblem(e, next) {
  const denied = e.name === 'NotAllowedError';
  view({
    field: 'keys', title: denied ? 'Microphone is blocked' : 'Can’t use the microphone',
    text: denied
      ? 'Allow the microphone when asked. If you aren’t asked, open Settings > Apps > Safari > Microphone, choose Ask or Allow, then try again.'
      : e.message === 'unsupported'
        ? 'Open this page in Safari using its https:// address.'
        : 'Close other apps that may be using the microphone, then try again.',
    buttons: [['Try again', () => withAudio(next), 'main wide']],
  });
}

/** Phone call, app switch or lost microphone: stop everything and wait for a tap. */
function pause() {
  const again = resume;
  closeAudio();
  if (!again) return;
  enter(null);
  view({
    field: 'keys', title: 'Paused', text: 'The microphone was turned off while you were away.',
    buttons: [['Continue', () => withAudio(again), 'main wide']],
  });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
$('back').onclick = () => home();

// ---------- Home ----------
function home() {
  enter(null);
  audio?.stream?.getTracks().forEach((t) => { t.enabled = false; });
  const r = saved.range;
  keyboard(r?.lo ?? null, r?.hi ?? null);
  if (!r) {
    view({
      field: 'keys', home: false, title: 'Find your comfortable range',
      text: 'Sing a few notes so the app knows which ones to give you. It takes about a minute. Audio stays on this phone.',
      buttons: [['Find my range', () => withAudio(rangeStart), 'main wide'], ['Set it by hand', () => rangeEdit(48, 60), 'wide']],
    });
    return;
  }
  const last = saved.history[0];
  const best = Math.max(0, ...saved.history.map((h) => h.score));
  view({
    field: 'keys', home: false, sub: `${P.noteName(r.lo)} to ${P.noteName(r.hi)}`,
    title: 'Match the note',
    text: last
      ? `Last test ${last.score} of ${P.TEST_NOTES}, best ${best}. You need ${P.PASS_SCORE} to pass.`
      : `Practise with the tuner first. Then take the test without it: ${P.PASS_SCORE} of ${P.TEST_NOTES} to pass.`,
    buttons: [
      ['Practice', () => withAudio(() => practice()), 'main'],
      ['Take the test', () => withAudio(() => testStart()), 'main'],
      ['Open tuner', () => withAudio(freeTuner)],
      ['Change range', () => rangeEdit(r.lo, r.hi)],
    ],
  });
}

// ---------- 1. Range ----------
function rangeStart() {
  enter(rangeStart);
  const hold = new P.HoldDetector(700);
  view({
    field: 'ring', title: 'Sing any easy note', text: 'Say “ahh” at a pitch that takes no effort, and hold it.',
    buttons: [['Set it by hand', () => rangeEdit(48, 60), 'wide']],
  });
  onFrame = (t, midi) => {
    $('note').textContent = midi === null ? '' : P.noteName(midi);
    const h = hold.push(t, midi);
    ring(h.progress);
    if (h.locked !== null) rangeLimit(-1, h.locked, h.locked);
  };
}

function rangeLimit(dir, lowest, highest) {
  enter(() => rangeLimit(dir, lowest, highest));
  const hold = new P.HoldDetector(700);
  const down = dir < 0;
  let edge = down ? lowest : highest;
  const show = () => { $('sub').textContent = `${down ? 'Lowest' : 'Highest'} so far: ${P.noteName(edge)}`; };
  view({
    field: 'ring', title: down ? 'Now step down' : 'Now step up',
    text: `Sing ${down ? 'lower' : 'higher'} one note at a time, holding each until the ring fills. Stop before it feels strained${down ? ' or croaky' : ''}.`,
    buttons: [
      ['Start over', () => rangeStart()],
      [down ? 'That’s my lowest' : 'That’s my highest', () => {
        if (down) rangeLimit(1, edge, highest); else rangeFound(lowest, edge);
      }, 'main'],
    ],
  });
  show();
  onFrame = (t, midi) => {
    $('note').textContent = midi === null ? '' : P.noteName(midi);
    const h = hold.push(t, midi);
    ring(h.progress);
    if (h.locked === null) return;
    edge = down ? Math.min(edge, h.locked) : Math.max(edge, h.locked);
    show();
    hold.reset();
  };
}

function rangeFound(lowest, highest) {
  const r = P.comfortableRange(lowest, highest);
  if (r) return rangeEdit(r.lo, r.hi, `You sang ${P.noteName(lowest)} to ${P.noteName(highest)}. The ends are trimmed where possible so every note feels easy.`);
  enter(null);
  keyboard(Math.round(lowest), Math.round(highest));
  view({
    field: 'keys', title: 'That range is too narrow',
    text: `You sang ${P.noteName(lowest)} to ${P.noteName(highest)}. The test needs at least ${P.MIN_SPAN} semitones, so try a little lower and higher.`,
    buttons: [['Try again', () => withAudio(rangeStart), 'main'], ['Set it by hand', () => rangeEdit(48, 60)]],
  });
}

function rangeEdit(lo, hi, text = 'Every note between these two should feel easy to sing.') {
  enter(null);
  view({
    field: 'keys', title: 'Your comfortable range', text,
    buttons: [
      ['Find by singing', () => withAudio(rangeStart)],
      ['Save range', () => { saved.range = { lo, hi }; save(); home(); }, 'main'],
    ],
  });
  const row = (label, get, set, min, max) => {
    const el = document.createElement('div');
    el.className = 'step';
    el.innerHTML = `<span>${label}</span><button aria-label="${label} down">−</button><output></output><button aria-label="${label} up">+</button>`;
    const [minus, plus] = el.querySelectorAll('button');
    minus.onclick = () => { set(get() - 1); draw(); };
    plus.onclick = () => { set(get() + 1); draw(); };
    const update = () => {
      el.querySelector('output').textContent = P.noteName(get());
      minus.disabled = get() <= min();
      plus.disabled = get() >= max();
    };
    $('extra').append(el);
    return update;
  };
  const rows = [
    row('Lowest note', () => lo, (v) => { lo = v; }, () => P.MIN_MIDI, () => hi - P.MIN_SPAN),
    row('Highest note', () => hi, (v) => { hi = v; }, () => lo + P.MIN_SPAN, () => P.MAX_MIDI),
  ];
  function draw() {
    rows.forEach((u) => u());
    keyboard(lo, hi);
    $('sub').textContent = `${P.noteName(lo)} to ${P.noteName(hi)}`;
  }
  draw();
}

// ---------- 2. Practice ----------
/** Median of the last few frames, so the needle doesn't jitter. */
function smoother() {
  let recent = [];
  return (midi) => {
    if (midi === null) { recent = []; return null; }
    recent = [...recent.slice(-4), midi];
    return P.median(recent);
  };
}

async function practice(target = P.pickNotes(saved.range.lo, saved.range.hi, 1)[0]) {
  const t = enter(() => practice(target));
  view({
    field: 'dial', note: P.noteName(target), title: 'Listen',
    text: 'Hear the note in your head before you sing it.',
    buttons: [
      ['Play again', () => practice(target)],
      ['Next note', () => practice(P.pickNotes(saved.range.lo, saved.range.hi, 1, target)[0]), 'main'],
    ],
  });
  await playTone(target);
  if (t !== token) return;
  $('title').textContent = 'Sing it back';
  $('text').textContent = 'Hold “ahh” and bring the needle into the middle band.';
  const smooth = smoother();
  onFrame = (_, raw) => {
    const midi = smooth(raw);
    const cents = midi === null ? null : (midi - target) * 100;
    $('field').classList.toggle('good', cents !== null && Math.abs(cents) <= P.TOLERANCE);
    needle(cents ?? 0);
    $('sub').textContent = cents === null ? '' : advice(cents);
  };
}

function advice(cents) {
  const size = Math.abs(cents);
  if (size <= P.TOLERANCE) return 'In tune';
  const way = cents > 0 ? 'high' : 'low';
  if (size < 100) return `${Math.round(size)} cents too ${way}`;
  const semis = Math.round(size / 100);
  if (semis === 12) return `One octave too ${way}`;
  return `${semis} semitone${semis > 1 ? 's' : ''} too ${way}`;
}

function freeTuner() {
  enter(freeTuner);
  view({ field: 'dial', note: '–', title: 'Tuner', text: 'Sing anything. The needle shows how far you are from the nearest note.' });
  const smooth = smoother();
  onFrame = (_, raw) => {
    const midi = smooth(raw);
    const cents = midi === null ? null : (midi - Math.round(midi)) * 100;
    $('field').classList.toggle('good', cents !== null && Math.abs(cents) <= P.TOLERANCE);
    needle(cents ?? 0);
    if (midi !== null) $('note').textContent = P.noteName(midi);
    $('sub').textContent = cents === null ? '' : `${cents >= 0 ? '+' : '−'}${Math.abs(Math.round(cents))} cents`;
  };
}

// ---------- 3. Test ----------
const LISTEN_MS = 10000;

function testStart() {
  enter(testStart);
  view({
    field: 'ring', mood: 'dark', note: '?', title: 'The tuner is off',
    text: `You’ll hear ${P.TEST_NOTES} notes. Sing each one back and hold it for a second. Your first steady note is your answer, so hear it in your head first.`,
    buttons: [['Start', () => testNote(P.pickNotes(saved.range.lo, saved.range.hi, P.TEST_NOTES), []), 'main wide']],
  });
}

/** Nothing on this screen may hint at the sung pitch until the answer is locked. */
async function testNote(notes, results) {
  const t = enter(() => testNote(notes, results));
  const target = notes[results.length];
  view({
    field: 'ring', mood: 'dark', count: `${results.length + 1} of ${notes.length}`, title: 'Listen', text: 'Wait for the note to finish.',
    buttons: [['Play again', () => testNote(notes, results), 'wide']],
  });
  await playTone(target);
  if (t !== token) return;
  $('title').textContent = 'Your turn';
  $('text').textContent = 'Sing the note and hold it steady.';
  const hold = new P.HoldDetector();
  let started = null;
  onFrame = (now, midi) => {
    started ??= now;
    const h = hold.push(now, midi);
    ring(h.progress);
    $('sub').textContent = h.progress > 0.2 ? 'Hold it' : 'Listening';
    // At the deadline, let a hold already under way finish.
    if (h.locked !== null || (now - started > LISTEN_MS && h.progress < 0.2)) {
      testReveal(notes, [...results, P.judge(target, h.locked)]);
    }
  };
}

function describe(r) {
  if (r.kind === 'none') return 'No steady note heard';
  if (r.kind === 'octave') return `Right note, wrong octave (${P.noteName(r.sung)})`;
  if (r.kind === 'hit') {
    const c = Math.round(Math.abs(r.cents));
    return c ? `In tune, ${c} cents ${r.cents > 0 ? 'sharp' : 'flat'}` : 'In tune, exactly';
  }
  const size = Math.abs(r.cents);
  return size < 100 ? `${Math.round(size)} cents ${r.kind}` : `${(size / 100).toFixed(1)} semitones ${r.kind}`;
}

function testReveal(notes, results) {
  enter(() => testReveal(notes, results));
  const r = results[results.length - 1];
  const done = results.length === notes.length;
  view({
    field: 'dial', mood: r.pass ? 'good' : '', count: `${results.length} of ${notes.length}`,
    note: P.noteName(r.target), sub: describe(r),
    title: r.pass ? 'Matched' : 'Missed',
    text: `${results.filter((x) => x.pass).length} matched so far.`,
    buttons: [
      ['Hear it again', () => playTone(r.target)],
      [done ? 'See result' : 'Next note', () => (done ? testEnd(results) : testNote(notes, results)), 'main'],
    ],
  });
  needle(r.kind === 'octave' ? 0 : r.cents ?? 0);
  if (done) {
    const { score, pass } = P.summarize(results);
    if (!results.saved) {
      results.saved = true;
      saved.history = [{ date: new Date().toISOString(), score, pass }, ...saved.history].slice(0, 50);
      save();
    }
  }
}

function testEnd(results) {
  enter(null);
  const { score, pass, tendency } = P.summarize(results);
  const habit = tendency === null ? ''
    : Math.abs(tendency) < 8 ? ' No habit of singing sharp or flat.'
      : ` You tend to sing about ${Math.abs(tendency)} cents ${tendency > 0 ? 'sharp' : 'flat'}.`;
  view({
    field: '', mood: pass ? 'good' : '', note: `${score}/${results.length}`, sub: pass ? 'Passed' : 'Not yet',
    title: pass ? 'You matched them without the tuner' : `${P.PASS_SCORE - score} more to pass`,
    text: `You need ${P.PASS_SCORE} of ${results.length} within ${P.TOLERANCE} cents.${habit}`,
    buttons: [['Practice', () => withAudio(() => practice())], ['Test again', () => withAudio(testStart), 'main']],
  });
  for (const r of results) {
    const el = document.createElement('div');
    el.className = 'row';
    el.innerHTML = `<b>${P.noteName(r.target)}</b><span class="${r.pass ? 'yes' : 'no'}">${describe(r)}</span>`;
    $('extra').append(el);
  }
}

home();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
