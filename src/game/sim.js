// Pure simulation helpers — fixed-timestep stepping, heat, dash and
// swept collision. No three.js / DOM, so scripts/test-sim.mjs can prove
// frame-pacing independence and collision fairness headlessly.

export const STEP = 1 / 120; // fixed physics step (s)
export const MAX_FRAME = 0.05; // dt clamp: a hitch never teleports entities

// Advance an accumulator by a (clamped) frame dt, calling step(h) for each
// whole fixed step. Returns the new accumulator remainder. Simulation
// outcome depends only on total elapsed time, not on display refresh rate.
export function advanceFixed(acc, frameDt, step, stepSize = STEP) {
  let a = acc + Math.min(Math.max(frameDt, 0), MAX_FRAME);
  let guard = 0;
  while (a >= stepSize - 1e-9 && guard < 16) { // epsilon: 144 Hz frame sums land a hair under
    step(stepSize);
    a -= stepSize;
    guard += 1;
  }
  // Spiral-of-death guard: drop un-simulatable backlog instead of freezing.
  if (a >= stepSize) a = 0;
  return a;
}

// --- Heat -----------------------------------------------------------------
export const HEAT_PER_SHOT = 5.5;
export const HEAT_COOL = 30; // per second
export const HEAT_MAX = 100;
export const HEAT_REARM = 35; // overheated lockout clears below this

export function stepHeat(state, dt) {
  // state: { heat, overheated } mutated in place (called at 120 Hz).
  state.heat = Math.max(0, state.heat - HEAT_COOL * dt);
  if (state.overheated && state.heat <= HEAT_REARM) state.overheated = false;
  return state;
}
export function addShotHeat(state) {
  state.heat = Math.min(HEAT_MAX, state.heat + HEAT_PER_SHOT);
  if (state.heat >= HEAT_MAX) state.overheated = true;
  return state.overheated;
}

// --- Dash / boost -----------------------------------------------------------
export const DASH_TIME = 0.32; // s of boost
export const DASH_COOLDOWN = 2.2; // s from trigger to ready again
export const DASH_SPEED = 7.5; // impulse velocity (world units/s)

export function stepDash(state, dt) {
  // state: { dashT, cooldown } mutated in place.
  if (state.dashT > 0) state.dashT = Math.max(0, state.dashT - dt);
  if (state.cooldown > 0) state.cooldown = Math.max(0, state.cooldown - dt);
  return state;
}
export const dashReady = (state) => state.cooldown <= 0;
export const dashCharge = (state) => 1 - state.cooldown / DASH_COOLDOWN; // 0..1 HUD
export function triggerDash(state) {
  if (!dashReady(state)) return false;
  state.dashT = DASH_TIME;
  state.cooldown = DASH_COOLDOWN;
  return true;
}

// --- Ship physics -----------------------------------------------------------
// Critically-damped-ish spring toward the steer target with acceleration
// limits and drag, so the ship has mass: it leans in, overshoots a touch,
// and settles — instead of teleport-lerping to the cursor.
export function stepShip(p, target, dt, dashVel = null) {
  // p: { x, y, vx, vy } mutated. Spring k tuned for ~0.18 s settle.
  const K = 90;
  const DRAG = 11;
  const ax = (target.x - p.x) * K - p.vx * DRAG + (dashVel ? dashVel.x : 0);
  const ay = (target.y - p.y) * K - p.vy * DRAG + (dashVel ? dashVel.y : 0);
  p.vx += ax * dt;
  p.vy += ay * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  return p;
}

// --- Swept collision --------------------------------------------------------
// Segment (a -> b) vs sphere. Prevents tunnelling at any frame rate / speed.
// sweptDistance is the closest approach of the segment to the centre;
// sweptHit is the boolean form used for damage.
export function sweptDistance(a, b, centre) {
  const abx = b.x - a.x; const aby = b.y - a.y; const abz = b.z - a.z;
  const apx = centre.x - a.x; const apy = centre.y - a.y; const apz = centre.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t = len2 > 0
    ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / len2))
    : 0;
  const dx = a.x + abx * t - centre.x;
  const dy = a.y + aby * t - centre.y;
  const dz = a.z + abz * t - centre.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
export function sweptHit(a, b, centre, r) {
  return sweptDistance(a, b, centre) < r;
}

// --- Graze (near-miss) bonus ------------------------------------------------
// A tracer that passes just outside a rock's hit sphere — close enough to
// shave regolith, not close enough to damage — earns a small flat bonus,
// once per tracer. Rewards tight aim without changing damage or combo.
export const GRAZE_BAND = 0.42; // world units beyond the hit radius
export const GRAZE_POINTS = 15;
export function isGraze(distance, hitRadius) {
  return distance >= hitRadius && distance < hitRadius + GRAZE_BAND;
}

// --- Combo pitch escalation -------------------------------------------------
// Each combo step raises the kill tone by a semitone (capped at x8 combo),
// so a hot streak is audible before it is read on the HUD.
export function comboPitch(combo) {
  const steps = Math.min(Math.max(combo, 1), 8) - 1;
  return Math.pow(2, steps / 12);
}

// --- Smooth difficulty ramp -------------------------------------------------
// Difficulty is continuous in (wave, progress-through-wave): eff runs
// 0 -> 1 across wave 1, 1 -> 2 across wave 2, ... Spawn interval, rock
// speed and class mix all derive from eff, so nothing jumps at the wave
// boundary — the banner marks a milestone, not a cliff.
export function effectiveDifficulty(level, progress = 0) {
  const p = Math.min(Math.max(progress, 0), 1);
  return Math.max(0, level - 1) + p;
}
export function spawnInterval(eff) {
  return Math.max(0.42, 1.18 - eff * 0.10);
}
export function speedMultiplier(eff) {
  return 1 + eff * 0.11;
}
// Class mix as probabilities; darts fade in through wave 2, tanks through
// wave 3, both capped so drones always remain the backbone.
export function classMix(eff) {
  const tank = Math.min(0.16, Math.max(0, (eff - 1.8) * 0.07));
  const dart = Math.min(0.38, Math.max(0, (eff - 0.8) * 0.18));
  return { drone: 1 - dart - tank, dart, tank };
}
export function pickEnemyType(roll, eff) {
  const mix = classMix(eff);
  if (roll < mix.tank) return 'tank';
  if (roll < mix.tank + mix.dart) return 'dart';
  return 'drone';
}

// --- Progression hook -------------------------------------------------------
// What the next run is chasing: the next class unlock early on, then wave
// milestones. killsPerLevel must match App's wave size.
const WAVE_MILESTONES = [5, 8, 10, 15, 20, 30];
export function nextUnlock(level, kills, killsPerLevel = 10) {
  if (level < 2) {
    return { wave: 2, label: 'Dart rocks', killsAway: Math.max(1, killsPerLevel - kills) };
  }
  if (level < 3) {
    return { wave: 3, label: 'Tank rocks (4 HP)', killsAway: Math.max(1, killsPerLevel * 2 - kills) };
  }
  const wave = WAVE_MILESTONES.find((w) => w > level) ?? level + 5;
  return { wave, label: `Wave ${wave} milestone`, killsAway: Math.max(1, (wave - 1) * killsPerLevel - kills) };
}

// --- Milestone / graze economy (team consult 2026-12-26) ------------------
// Predictable relief: every 20 kills instantly recharges shield; every
// 5 grazes vents shield recharge too. Pure predicates, unit-tested.
export const MILESTONE_KILLS = 20;
export const GRAZE_VENT_EVERY = 5;
export const isMilestoneKill = (kills) => kills > 0 && kills % MILESTONE_KILLS === 0;
export const isGrazeVent = (grazes) => grazes > 0 && grazes % GRAZE_VENT_EVERY === 0;
export const hitmarkerScale = (combo) => 1 + (Math.min(Math.max(combo, 1), 8) - 1) * 0.06;
