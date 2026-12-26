// Tiny WebAudio synth for retro SFX — no audio assets needed.
// Lifecycle: context is created/resumed only from a user gesture
// (unlockAudio), mute persists in localStorage, every node disconnects
// itself onended, and disposeAudio() tears the graph down on unmount.
let ctx = null;
let master = null;
const MUTE_KEY = 'space-blaster-muted';
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch { /* private mode */ }

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.9;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// Call from the first pointer/key gesture so the browser unlocks audio.
export function unlockAudio() { ensure(); }

export function setMuted(value) {
  muted = value;
  try { localStorage.setItem(MUTE_KEY, value ? '1' : '0'); } catch { /* ignore */ }
  if (master && ctx) master.gain.setTargetAtTime(value ? 0 : 0.9, ctx.currentTime, 0.02);
}
export function isMuted() { return muted; }

// Full teardown for unmount/restart: no orphaned context or nodes.
export function disposeAudio() {
  if (!ctx) return;
  const c = ctx;
  ctx = null; master = null;
  c.close().catch(() => {});
}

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
  osc.connect(gain).connect(master);
  osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

// One shared noise buffer, regenerated only if the sample rate changes —
// allocating a fresh buffer per explosion was GC churn in the hot path.
let noiseBuffer = null;
function noise({ dur = 0.3, vol = 0.12, delay = 0, lowpass = 1200 }) {
  if (muted) return;
  const ac = ensure();
  if (!ac) return;
  if (!noiseBuffer || noiseBuffer.sampleRate !== ac.sampleRate) {
    noiseBuffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const t0 = ac.currentTime + delay;
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(lowpass, t0);
  filter.frequency.exponentialRampToValueAtTime(Math.max(60, lowpass * 0.35), t0 + dur);
  const gain = ac.createGain();
  gain.gain.setValueAtTime(vol, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(gain).connect(master);
  src.onended = () => { src.disconnect(); filter.disconnect(); gain.disconnect(); };
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

export const sfx = {
  shoot() { tone({ freq: 880, end: 220, type: 'sawtooth', dur: 0.09, vol: 0.032 }); },
  // Combo pitch escalation: +1 semitone per combo step (see sim.comboPitch),
  // tank kills (power > 1) land deeper and louder. A bright sparkle joins
  // from x4 so a hot streak sounds different, not just higher.
  hit(combo = 1, power = 1) {
    const steps = Math.min(Math.max(combo, 1), 8) - 1;
    const pitch = Math.pow(2, steps / 12);
    noise({ dur: 0.22 * power, vol: Math.min(0.16, 0.10 * power), lowpass: 1800 * pitch });
    tone({ freq: (220 * pitch) / power, end: (55 * pitch) / power, type: 'triangle', dur: 0.2 * power, vol: 0.08 });
    if (combo >= 4) tone({ freq: 1320 * pitch, type: 'sine', dur: 0.12, vol: 0.035, delay: 0.03 });
  },
  // Graze tick: short, high, quiet — a shave, not a kill.
  graze() { tone({ freq: 1980, end: 1560, type: 'sine', dur: 0.06, vol: 0.03 }); },
  breach() { tone({ freq: 160, end: 60, type: 'sawtooth', dur: 0.4, vol: 0.12 }); noise({ dur: 0.4, vol: 0.08, lowpass: 700 }); },
  dash() { noise({ dur: 0.34, vol: 0.09, lowpass: 2600 }); tone({ freq: 240, end: 720, type: 'sine', dur: 0.3, vol: 0.05 }); },
  shield() { tone({ freq: 660, end: 990, type: 'sine', dur: 0.22, vol: 0.07 }); tone({ freq: 1320, type: 'sine', dur: 0.18, vol: 0.04, delay: 0.06 }); },
  overheat() { tone({ freq: 1180, end: 1180, type: 'square', dur: 0.09, vol: 0.045 }); tone({ freq: 1180, type: 'square', dur: 0.09, vol: 0.045, delay: 0.13 }); },
  levelUp() { [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.16, vol: 0.07, delay: i * 0.09 })); },
  gameOver() { [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.28, vol: 0.09, delay: i * 0.18 })); },
  start() { [262, 392, 523].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.14, vol: 0.07, delay: i * 0.08 })); },
};
