// Shared radial-gradient sprite texture (muzzle flash, stars, nebula,
// particles). Created lazily once; never per-frame or per-entity.
import * as THREE from 'three';

let tex = null;
export function glowTexture() {
  if (!tex) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.4, 'rgba(255,255,255,0.32)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    tex = new THREE.CanvasTexture(c);
  }
  return tex;
}
