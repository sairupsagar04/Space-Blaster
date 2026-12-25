// Headless proof for fixed-timestep pacing, heat/dash rules and swept
// collision fairness. Run: node scripts/test-sim.mjs
import {
  advanceFixed, STEP, stepHeat, addShotHeat, HEAT_MAX,
  stepDash, triggerDash, dashReady, dashCharge, DASH_COOLDOWN,
  stepShip, sweptHit,
} from '../src/game/sim.js';

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${detail}`);
  if (!cond) failures++;
};

// 1. Fixed timestep: same total time at 30/60/144 Hz => same step count
//    and same ship trajectory (frame pacing cannot change physics).
for (const hz of [30, 60, 144, 240]) {
  let acc = 0; let steps = 0;
  const ship = { x: 0, y: 0, vx: 0, vy: 0 };
  for (let f = 0; f < hz * 2; f++) {
    acc = advanceFixed(acc, 1 / hz, (h) => { steps++; stepShip(ship, { x: 1.6, y: 0.4 }, h); });
  }
  check(`2s at ${hz}Hz = 240 steps, ship settled`, steps === 240 && Math.abs(ship.x - 1.6) < 0.02,
    `steps=${steps} x=${ship.x.toFixed(3)}`);
}
// A 500 ms hitch is clamped: at most MAX_FRAME worth of steps, no teleport.
{
  let steps = 0;
  advanceFixed(0, 0.5, () => { steps++; });
  check('hitch dt clamped', steps <= Math.ceil(0.05 / STEP), `steps=${steps}`);
}

// 2. Heat: sustained fire overheats and locks out; cooling rearms.
{
  const s = { heat: 0, overheated: false };
  let shots = 0;
  while (!s.overheated && shots < 100) { addShotHeat(s); shots++; }
  check('sustained fire overheats', s.overheated && s.heat >= HEAT_MAX, `shots=${shots}`);
  for (let t = 0; t < 3; t += STEP) stepHeat(s, STEP);
  check('heat cools and rearms', !s.overheated && s.heat < 35, `heat=${s.heat.toFixed(1)}`);
  // Tap fire at the 0.13 s cadence with cooling never overheats quickly:
  const s2 = { heat: 0, overheated: false };
  for (let i = 0; i < 40; i++) { addShotHeat(s2); for (let t = 0; t < 0.13; t += STEP) stepHeat(s2, STEP); }
  check('paced fire stays under lockout for 40 shots', !s2.overheated, `heat=${s2.heat.toFixed(1)}`);
}

// 3. Dash: trigger once, cooldown blocks retrigger, charge refills 0->1.
{
  const d = { dashT: 0, cooldown: 0 };
  check('dash triggers when ready', triggerDash(d) && d.dashT > 0);
  check('dash blocked during cooldown', !triggerDash(d) && !dashReady(d));
  for (let t = 0; t < DASH_COOLDOWN; t += STEP) stepDash(d, STEP);
  check('dash ready after cooldown, charge full', dashReady(d) && Math.abs(dashCharge(d) - 1) < 0.02);
}

// 4. Swept collision: a bullet crossing a rock entirely within one step
//    still registers (no tunnelling), and a clean miss stays a miss.
{
  const rock = { x: 0, y: 0, z: -10 };
  check('tunnelling bullet still hits',
    sweptHit({ x: 0, y: 0, z: -8 }, { x: 0, y: 0, z: -12 }, rock, 0.55));
  check('offset bullet misses',
    !sweptHit({ x: 2, y: 0, z: -8 }, { x: 2, y: 0, z: -12 }, rock, 0.55));
  check('grazing bullet within radius hits',
    sweptHit({ x: 0.5, y: 0, z: -8 }, { x: 0.5, y: 0, z: -12 }, rock, 0.55));
  check('bullet stopping short misses',
    !sweptHit({ x: 0, y: 0, z: -6 }, { x: 0, y: 0, z: -8 }, rock, 0.55));
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll sim tests passed.');
process.exit(failures ? 1 : 0);
