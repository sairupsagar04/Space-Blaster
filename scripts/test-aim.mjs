// Headless numeric proof that crosshair, ray and bullet agree.
// Run: node scripts/test-aim.mjs
import { rayFromNdc, pointAtZ, projectToNdc, chooseAimPoint, bulletVelocity, closestApproach } from '../src/game/aim.js';

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${detail}`);
  if (!cond) failures++;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// 1. Fallback aim point projects back to the exact crosshair NDC,
//    for a grid of aim positions and aspects (incl. portrait phone).
for (const aspect of [1.78, 1.33, 0.5, 2.4]) {
  for (const ix of [-1, -0.4, 0, 0.37, 1]) {
    for (const iy of [-1, -0.2, 0.55, 1]) {
      const ray = rayFromNdc(ix, iy, aspect);
      const aim = pointAtZ(ray, -24);
      const [nx, ny] = projectToNdc(aim, aspect);
      if (!near(nx, ix, 1e-9) || !near(ny, iy, 1e-9)) {
        check(`fallback NDC aspect=${aspect} (${ix},${iy})`, false, `got (${nx},${ny})`);
      }
    }
  }
}
check('fallback aim = crosshair NDC at all aspects/positions', failures === 0);

// 2. Bullet fired at a rock under the crosshair passes through the rock's
//    position at bullet-arrival time (lead applied), at every depth —
//    the old fixed z=-16 plane only satisfied this at z=-16.
for (const z of [-26, -20, -16, -10, -4, 0]) {
  const aspect = 1.78;
  const rock = { pos: [1.8, 0.9, z], radius: 0.55, velZ: 3.4 };
  const [ix, iy] = projectToNdc(rock.pos, aspect); // crosshair exactly on rock
  const ray = rayFromNdc(ix, iy, aspect);
  const muzzle = [0.52, -0.53, 2.0]; // right cannon, ship low-centre
  const { aim, target } = chooseAimPoint(ray, muzzle, [rock]);
  const vel = bulletVelocity(muzzle, aim);
  // Simulate bullet + rock until bullet reaches aim depth.
  const tArrive = (aim[2] - muzzle[2]) / vel[2];
  const bulletAt = [muzzle[0] + vel[0] * tArrive, muzzle[1] + vel[1] * tArrive, muzzle[2] + vel[2] * tArrive];
  const rockAt = [rock.pos[0], rock.pos[1], rock.pos[2] + rock.velZ * tArrive];
  const miss = Math.hypot(bulletAt[0] - rockAt[0], bulletAt[1] - rockAt[1], bulletAt[2] - rockAt[2]);
  check(`rock hit at z=${z}`, target === rock && miss < 0.01, `miss=${miss.toExponential(2)}`);
}

// 3. Crosshair near (not on) a rock still converges on it; far rock ignored.
{
  const aspect = 1.78;
  const rock = { pos: [-2.5, 1.2, -14], radius: 0.42, velZ: 5.6 };
  const [ix, iy] = projectToNdc(rock.pos, aspect);
  const nearRay = rayFromNdc(ix + 0.03, iy - 0.02, aspect);
  check('near-miss crosshair still targets rock',
    chooseAimPoint(nearRay, [0, 0, 2], [rock]).target === rock);
  const farRay = rayFromNdc(-ix, -iy, aspect);
  check('crosshair elsewhere does not target rock',
    chooseAimPoint(farRay, [0, 0, 2], [rock]).target === null);
}

// 4. Most-centred rock wins when two overlap the crosshair.
{
  const aspect = 1.78;
  const a = { pos: [0.4, 0.2, -12], radius: 0.55, velZ: 3.4 };
  const b = { pos: [0.05, 0.02, -20], radius: 0.95, velZ: 1.9 };
  const ray = rayFromNdc(0, 0, aspect);
  const dA = closestApproach(ray, a.pos).dist;
  const dB = closestApproach(ray, b.pos).dist;
  check('centred rock chosen', chooseAimPoint(ray, [0, 0, 2], [a, b]).target === (dA - a.radius < dB - b.radius ? a : b));
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll aim tests passed.');
process.exit(failures ? 1 : 0);
