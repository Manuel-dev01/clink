// The Clink! cue: a synthesized metallic coin clink (no audio file) plus a short haptic.
// Browsers only allow audio after a user gesture; call unlockFx() from a tap (e.g. "Join").

let ctx: AudioContext | null = null;

function ac(): AudioContext | null {
  const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  if (!ctx) ctx = new C();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function hit(c: AudioContext, t0: number, f0: number, gain: number) {
  const out = c.createGain();
  out.gain.value = gain;
  out.connect(c.destination);
  for (const [r, a, d] of [[1, 1, 0.38], [2.76, 0.55, 0.2], [5.4, 0.32, 0.11], [8.93, 0.18, 0.06]]) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(f0 * r, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(a, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    o.connect(g);
    g.connect(out);
    o.start(t0);
    o.stop(t0 + d + 0.02);
  }
  const n = c.createBuffer(1, Math.round(c.sampleRate * 0.01), c.sampleRate);
  const ch = n.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
  const s = c.createBufferSource();
  const hp = c.createBiquadFilter();
  const ng = c.createGain();
  s.buffer = n;
  hp.type = "highpass";
  hp.frequency.value = 4000;
  ng.gain.value = 0.25;
  s.connect(hp);
  hp.connect(ng);
  ng.connect(out);
  s.start(t0);
}

/** Create/resume the audio context inside a user gesture so later clinks can play. */
export function unlockFx() {
  try {
    ac();
  } catch {
    /* no audio */
  }
}

export function clink(vol = 0.3, pitch = 1) {
  try {
    const c = ac();
    if (!c) return;
    const t = c.currentTime + 0.005;
    hit(c, t, 1900 * pitch, vol);
    hit(c, t + 0.075, 2030 * pitch, vol * 0.45);
  } catch {
    /* no audio */
  }
}

export function haptic(p: number | number[] = [10, 30, 14]) {
  try {
    navigator.vibrate?.(p);
  } catch {
    /* no vibration */
  }
}

/** The payout moment: sound + haptic. */
export function payoutFx(vol = 0.32) {
  clink(vol);
  haptic();
}
