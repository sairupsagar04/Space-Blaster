import * as THREE from 'three';

// Cinematic layer assets — all procedural canvas textures, licence-clean,
// zero download. Ten-layer method: PBR roughness + normal maps (layers
// 2-3), PMREM environment for ambient/reflections (7-8).

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}

// Seeded value noise heightfield, tileable via wrapped lattice.
function heightField(size, cells, seed) {
  const grid = new Float32Array(cells * cells);
  let s = seed;
  const rand = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const at = (x, y) => grid[((y % cells + cells) % cells) * cells + ((x % cells + cells) % cells)];
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0; let amp = 0.55; let freq = 1;
      for (let o = 0; o < 4; o++) {
        const gx = (x / size) * cells * freq; const gy = (y / size) * cells * freq;
        const xi = Math.floor(gx); const yi = Math.floor(gy);
        const xf = gx - xi; const yf = gy - yi;
        const u = xf * xf * (3 - 2 * xf); const w = yf * yf * (3 - 2 * yf);
        const l = (a, b, t) => a + (b - a) * t;
        v += amp * l(l(at(xi * freq, yi * freq), at((xi + 1) * freq, yi * freq), u),
          l(at(xi * freq, (yi + 1) * freq), at((xi + 1) * freq, (yi + 1) * freq), u), w);
        amp *= 0.5; freq *= 2;
      }
      h[y * size + x] = v;
    }
  }
  return h;
}

function normalTexture(height, size, strength) {
  const [c, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const at = (x, y) => height[((y % size + size) % size) * size + ((x % size + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      img.data[o] = (dx * inv * 0.5 + 0.5) * 255;
      img.data[o + 1] = (dy * inv * 0.5 + 0.5) * 255;
      img.data[o + 2] = (inv * 0.5 + 0.5) * 255;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function roughnessTexture(height, size, base, spread) {
  const [c, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, (base + (height[i] - 0.5) * spread) * 255));
    const o = i * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

let rockMaps = null;
export function getRockMaps() {
  if (!rockMaps) {
    const h = heightField(256, 8, 1234567);
    rockMaps = {
      normalMap: normalTexture(h, 256, 2.4),
      roughnessMap: roughnessTexture(h, 256, 0.92, 0.35),
    };
    rockMaps.normalMap.repeat.set(3, 3);
    rockMaps.roughnessMap.repeat.set(3, 3);
  }
  return rockMaps;
}

let hullMaps = null;
export function getHullMaps() {
  if (!hullMaps) {
    // Panelled hull: height = panel seams + rivet rows over fine grain.
    const size = 256;
    const h = heightField(size, 16, 987654);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const seam = (x % 64 < 2 || y % 64 < 2) ? -0.35 : 0;
        const rivet = ((x % 64 === 6 || x % 64 === 57) && y % 16 === 8) ? 0.25 : 0;
        h[y * size + x] = h[y * size + x] * 0.35 + seam + rivet;
      }
    }
    hullMaps = {
      normalMap: normalTexture(h, size, 1.6),
      roughnessMap: roughnessTexture(h, size, 0.38, 0.5),
    };
  }
  return hullMaps;
}

// Equirect space environment for PMREM: dark void, warm key glow toward
// the black hole, cool rim opposite, faint nebula bands. Gives metals
// something real to reflect (layer 8) and soft ambient (layer 7).
export function makeSpaceEnvTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#0a1226');
  grad.addColorStop(0.5, '#04060c');
  grad.addColorStop(1, '#0d0a14');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);
  const blob = (x, y, r, color) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  blob(380, 105, 120, 'rgba(255,166,88,0.95)'); // black-hole key
  blob(380, 105, 34, 'rgba(255,226,180,1)');
  blob(90, 140, 110, 'rgba(64,110,190,0.55)'); // cool rim
  blob(210, 60, 90, 'rgba(90,50,130,0.35)');
  blob(300, 200, 100, 'rgba(20,90,90,0.30)');
  let s = 424242;
  const rand = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  for (let i = 0; i < 700; i++) {
    const r = rand() < 0.92 ? 0.7 : 1.6;
    ctx.globalAlpha = 0.25 + rand() * 0.75;
    ctx.fillRect(rand() * 512, rand() * 256, r, r);
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
