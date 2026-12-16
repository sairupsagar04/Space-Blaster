// Tiny WebAudio synth for retro SFX — no audio assets needed.
let ctx = null;
let muted = false;

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function setMuted(value) { muted = value; }
export function isMuted() { return muted; }

function tone({ freq = 440, end = null, type = 'square', dur = 0.12, vol = 0.08, delay = 0 }) {
  if (muted) return;
  const ac = ensure();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (end) osc.frequency.exponentialRampToValueAtTime(Math.max(20, end), t0 + dur);
  gain.gain.setValueAtTime(vol, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise({ dur = 0.3, vol = 0.12, delay = 0, lowpass = 1200 }) {
  if (muted) return;
  const ac = ensure();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const buffer = ac.createBuffer(1, ac.sampleRate * dur, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = lowpass;
  const gain = ac.createGain();
  gain.gain.setValueAtTime(vol, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(gain).connect(ac.destination);
  src.start(t0);
}

export const sfx = {
  shoot() { tone({ freq: 880, end: 220, type: 'sawtooth', dur: 0.09, vol: 0.035 }); },
  hit() { noise({ dur: 0.22, vol: 0.10, lowpass: 1800 }); tone({ freq: 220, end: 55, type: 'triangle', dur: 0.2, vol: 0.08 }); },
  breach() { tone({ freq: 160, end: 60, type: 'sawtooth', dur: 0.4, vol: 0.12 }); noise({ dur: 0.4, vol: 0.08, lowpass: 700 }); },
  levelUp() { [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.16, vol: 0.07, delay: i * 0.09 })); },
  gameOver() { [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.28, vol: 0.09, delay: i * 0.18 })); },
  start() { [262, 392, 523].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.14, vol: 0.07, delay: i * 0.08 })); },
};
