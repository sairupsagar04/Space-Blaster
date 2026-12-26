// Headless proof for fixed-timestep pacing, heat/dash rules and swept
// collision fairness. Run: node scripts/test-sim.mjs
import {
  advanceFixed, STEP, stepHeat, addShotHeat, HEAT_MAX,
  stepDash, triggerDash, dashReady, dashCharge, DASH_COOLDOWN,
  stepShip, sweptHit, sweptDistance, isGraze, GRAZE_BAND,
  comboPitch, effectiveDifficulty, spawnInterval, speedMultiplier,
  classMix, pickEnemyType, nextUnlock, isMilestoneKill, isGrazeVent, hitmarkerScale,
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

// 5. Graze band: just outside hit radius counts, inside is a hit, far is
//    nothing. sweptDistance agrees with sweptHit.
{
  const rock = { x: 0, y: 0, z: -10 };
  const r = 0.71;
  const dGraze = sweptDistance({ x: 0.9, y: 0, z: -8 }, { x: 0.9, y: 0, z: -12 }, rock);
  check('graze distance in band', isGraze(dGraze, r) && !sweptHit({ x: 0.9, y: 0, z: -8 }, { x: 0.9, y: 0, z: -12 }, rock, r),
    `d=${dGraze.toFixed(2)} band<${(r + GRAZE_BAND).toFixed(2)}`);
  check('hit is not a graze', !isGraze(0.5, r));
  check('far miss is not a graze', !isGraze(r + GRAZE_BAND + 0.01, r));
}

// 6. Combo pitch: semitone per step, capped at x8.
{
  check('combo x1 = unity pitch', comboPitch(1) === 1);
  check('combo pitch rises monotonically', comboPitch(2) > 1 && comboPitch(8) > comboPitch(4));
  check('combo pitch caps at x8', comboPitch(20) === comboPitch(8),
    `x8=${comboPitch(8).toFixed(3)}`);
}

// 7. Difficulty ramp: continuous across wave boundaries, monotonic,
//    bounded; class mix fades darts/tanks in and always sums to 1.
{
  const endWave1 = effectiveDifficulty(1, 1);
  const startWave2 = effectiveDifficulty(2, 0);
  check('no difficulty cliff at wave boundary', Math.abs(endWave1 - startWave2) < 1e-9,
    `eff ${endWave1} -> ${startWave2}`);
  check('spawn interval shrinks then floors',
    spawnInterval(0) > spawnInterval(2) && spawnInterval(50) === 0.42);
  check('speed multiplier grows with difficulty',
    speedMultiplier(0) === 1 && speedMultiplier(3) > speedMultiplier(1));
  const m0 = classMix(0); const m2 = classMix(2); const m9 = classMix(9);
  check('wave 1 is all drones', m0.drone === 1 && m0.dart === 0 && m0.tank === 0);
  check('darts/tanks fade in, mix sums to 1',
    m2.dart > 0 && m9.tank > 0 && Math.abs(m9.drone + m9.dart + m9.tank - 1) < 1e-9,
    `eff9 drone=${m9.drone.toFixed(2)} dart=${m9.dart.toFixed(2)} tank=${m9.tank.toFixed(2)}`);
  check('pickEnemyType respects mix order',
    pickEnemyType(0, 0) === 'drone' && pickEnemyType(0.01, 9) === 'tank' && pickEnemyType(0.99, 9) === 'drone');
}

// 8. Progression hook: next unlock label + kills-away arithmetic.
{
  const u1 = nextUnlock(1, 4, 10);
  check('wave 1 chases darts', u1.wave === 2 && u1.killsAway === 6, JSON.stringify(u1));
  const u2 = nextUnlock(2, 17, 10);
  check('wave 2 chases tanks', u2.wave === 3 && u2.killsAway === 3, JSON.stringify(u2));
  const u3 = nextUnlock(3, 25, 10);
  check('wave 3+ chases milestone', u3.wave === 5 && u3.killsAway === 15, JSON.stringify(u3));
}

check('milestone every 20 kills', isMilestoneKill(20)&&isMilestoneKill(40)&&!isMilestoneKill(19)&&!isMilestoneKill(0));
check('graze vent every 5', isGrazeVent(5)&&!isGrazeVent(4));
check('hitmarker scales with combo capped', hitmarkerScale(1)===1&&hitmarkerScale(8)>hitmarkerScale(2)&&hitmarkerScale(99)===hitmarkerScale(8));
console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll sim tests passed.');
process.exit(failures ? 1 : 0);
