// Pure aim math — no three.js, so it can be unit-tested headlessly
// (scripts/test-aim.mjs). The DOM crosshair, the camera ray and the bullet
// must all describe the same line; this module is the single source.
//
// Why convergence instead of a fixed aim plane: a bullet fired from the
// muzzle through a point on the crosshair ray at one depth only crosses
// the crosshair at that depth. Rocks live at every depth between spawn
// (z=-26) and the station, so a fixed plane (the old z=-16) looks aligned
// for a moment and off everywhere else. Instead we converge on the rock
// the crosshair is actually over (with lead for its approach speed), and
// fall back to the spawn plane when aiming at empty space.

export function rayFromNdc(ix, iy, aspect, fovDeg = 65, cameraPos = [0, 0, 5]) {
  const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
  // Camera looks down -Z, up +Y. NDC x right, y up.
  const dir = [ix * tanHalf * aspect, iy * tanHalf, -1];
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  return { origin: [...cameraPos], dir: [dir[0] / len, dir[1] / len, dir[2] / len] };
}

export function pointAtZ(ray, z) {
  const t = (z - ray.origin[2]) / ray.dir[2];
  return [
    ray.origin[0] + ray.dir[0] * t,
    ray.origin[1] + ray.dir[1] * t,
    z,
  ];
}

// Closest approach of a point to the ray: { t along ray, perp distance }.
export function closestApproach(ray, point) {
  const px = point[0] - ray.origin[0];
  const py = point[1] - ray.origin[1];
  const pz = point[2] - ray.origin[2];
  const t = px * ray.dir[0] + py * ray.dir[1] + pz * ray.dir[2];
  const cx = ray.origin[0] + ray.dir[0] * t;
  const cy = ray.origin[1] + ray.dir[1] * t;
  const cz = ray.origin[2] + ray.dir[2] * t;
  return { t, dist: Math.hypot(point[0] - cx, point[1] - cy, point[2] - cz) };
}

// Project a world point back to NDC — the inverse of rayFromNdc. Used by
// tests to prove a point sits exactly under the crosshair.
export function projectToNdc(point, aspect, fovDeg = 65, cameraPos = [0, 0, 5]) {
  const tanHalf = Math.tan((fovDeg * Math.PI) / 360);
  const dz = cameraPos[2] - point[2];
  return [
    (point[0] - cameraPos[0]) / (dz * tanHalf * aspect),
    (point[1] - cameraPos[1]) / (dz * tanHalf),
  ];
}

// Choose where the bullet should converge.
// enemies: [{ pos: [x,y,z] | {x,y,z}, radius, velZ }]
// Returns { aim: [x,y,z], target: enemy|null }
export function chooseAimPoint(ray, muzzle, enemies, bulletSpeed = 38, fallbackZ = -24) {
  let best = null;
  let bestScore = Infinity;
  for (const e of enemies) {
    const p = Array.isArray(e.pos) ? e.pos : [e.pos.x, e.pos.y, e.pos.z];
    if (p[2] > muzzle[2]) continue; // behind the muzzle
    const { t, dist } = closestApproach(ray, p);
    if (t <= 0) continue;
    // Crosshair over (or near) the rock, allowing a little magnetism.
    if (dist > e.radius + 0.45) continue;
    const score = dist - e.radius; // most-centred rock wins
    if (score < bestScore) { bestScore = score; best = { e, p }; }
  }
  if (!best) return { aim: pointAtZ(ray, fallbackZ), target: null };
  const { e, p } = best;
  // Lead the rock: it keeps approaching while the bullet travels. Iterate,
  // because leading lengthens the bullet's trip (one pass under-leads).
  let aim = [p[0], p[1], p[2]];
  for (let i = 0; i < 6; i++) {
    const travel = Math.hypot(aim[0] - muzzle[0], aim[1] - muzzle[1], aim[2] - muzzle[2]) / bulletSpeed;
    aim = [p[0], p[1], p[2] + (e.velZ || 0) * travel];
  }
  return { aim, target: e };
}

export function bulletVelocity(muzzle, aim, speed = 38) {
  const dx = aim[0] - muzzle[0];
  const dy = aim[1] - muzzle[1];
  const dz = aim[2] - muzzle[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return [(dx / len) * speed, (dy / len) * speed, (dz / len) * speed];
}
