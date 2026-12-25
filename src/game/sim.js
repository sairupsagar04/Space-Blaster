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
// Segment (a -> b) vs sphere: true if the bullet's path this step passes
// within r of the centre. Prevents tunnelling at any frame rate / speed.
export function sweptHit(a, b, centre, r) {
  const abx = b.x - a.x; const aby = b.y - a.y; const abz = b.z - a.z;
  const apx = centre.x - a.x; const apy = centre.y - a.y; const apz = centre.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t = len2 > 0
    ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / len2))
    : 0;
  const dx = a.x + abx * t - centre.x;
  const dy = a.y + aby * t - centre.y;
  const dz = a.z + abz * t - centre.z;
  return dx * dx + dy * dy + dz * dz < r * r;
}
