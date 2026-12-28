import React, { memo, useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { glowTexture } from '../game/glowTexture.js';
import { makeSpaceEnvTexture } from './cinematic.js';

// Forward-flight environment: three parallax star layers streaming toward
// the camera (the ship is always moving forward), soft nebula sprites
// drifting past for depth, a camera rig (micro shake + dash FOV kick), and
// pooled particle/shockwave effects. All buffers are preallocated and
// recycled — zero per-frame allocation, no per-enemy lights, no remounts.

const STAR_LAYERS = [
  { count: 900, size: 0.055, speed: 5, spread: 46, opacity: 0.55 },
  { count: 650, size: 0.09, speed: 10, spread: 36, opacity: 0.8 },
  { count: 320, size: 0.15, speed: 17, spread: 27, opacity: 1 },
];

export const StarLayers = memo(function StarLayers({ fxRef, frozen }) {
  const layers = useMemo(() => STAR_LAYERS.map((cfg) => {
    const pos = new Float32Array(cfg.count * 3);
    const col = new Float32Array(cfg.count * 3);
    const tint = new THREE.Color();
    for (let i = 0; i < cfg.count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * cfg.spread * 2;
      pos[i * 3 + 1] = (Math.random() - 0.5) * cfg.spread * 1.15;
      pos[i * 3 + 2] = 6 - Math.random() * 66;
      tint.setHSL(0.58 + Math.random() * 0.14, Math.random() * 0.55, 0.62 + Math.random() * 0.36);
      col.set([tint.r, tint.g, tint.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return { cfg, geo };
  }), []);
  useEffect(() => () => layers.forEach(({ geo }) => geo.dispose()), [layers]);
  useFrame((_, dt) => {
    if (frozen) return;
    const step = Math.min(dt, 0.05);
    const speedMul = fxRef.current.speed;
    for (const { cfg, geo } of layers) {
      const pos = geo.attributes.position.array;
      const dz = cfg.speed * speedMul * step;
      for (let i = 0; i < cfg.count; i++) {
        pos[i * 3 + 2] += dz;
        if (pos[i * 3 + 2] > 6) { // recycle behind the playfield
          pos[i * 3 + 2] -= 66;
          pos[i * 3] = (Math.random() - 0.5) * cfg.spread * 2;
          pos[i * 3 + 1] = (Math.random() - 0.5) * cfg.spread * 1.15;
        }
      }
      geo.attributes.position.needsUpdate = true;
    }
  });
  return (
    <group>
      {layers.map(({ cfg, geo }, i) => (
        <points key={i} geometry={geo} frustumCulled={false}>
          <pointsMaterial size={cfg.size} map={glowTexture()} vertexColors transparent
            opacity={cfg.opacity} depthWrite={false} blending={THREE.AdditiveBlending} sizeAttenuation fog={false} />
        </points>
      ))}
    </group>
  );
});

const NEBULAE = [
  { pos: [-17, 7, -52], scale: 34, color: '#1d3a6e', opacity: 0.34 },
  { pos: [15, -9, -46], scale: 28, color: '#4a2340', opacity: 0.30 },
  { pos: [-9, -13, -58], scale: 40, color: '#123a3a', opacity: 0.30 },
  { pos: [20, 11, -60], scale: 36, color: '#3a2a12', opacity: 0.26 },
  { pos: [0, 16, -64], scale: 44, color: '#1a2450', opacity: 0.28 },
];

export const Nebula = memo(function Nebula({ fxRef, frozen }) {
  const refs = useRef([]);
  useFrame((_, dt) => {
    if (frozen) return;
    const step = Math.min(dt, 0.05) * fxRef.current.speed;
    refs.current.forEach((m, i) => {
      if (!m) return;
      m.position.z += step * 1.15; // slow parallax drift past the ship
      m.material.rotation += step * 0.004 * (i % 2 ? 1 : -1);
      if (m.position.z > -18) m.position.z = -64;
    });
  });
  return (
    <group>
      {NEBULAE.map((n, i) => (
        <sprite key={i} ref={(m) => { refs.current[i] = m; }} position={n.pos} scale={[n.scale, n.scale * 0.72, 1]}>
          <spriteMaterial map={glowTexture()} color={n.color} transparent opacity={n.opacity}
            depthWrite={false} blending={THREE.AdditiveBlending} fog={false} />
        </sprite>
      ))}
    </group>
  );
});

// Camera rig: micro shake on hits/breaches + FOV kick while dashing.
// Shake is translation-only and tiny; the aim ray is built from the live
// camera position/fov, so crosshair alignment is preserved.
export const CameraRig = memo(function CameraRig({ fxRef, frozen }) {
  const t = useRef(0);
  useFrame((state, dt) => {
    const step = Math.min(dt, 0.05);
    t.current += step;
    const fx = fxRef.current;
    fx.shake = Math.max(0, fx.shake - step * 2.6);
    const amp = frozen ? 0 : fx.shake * 0.045;
    const cam = state.camera;
    cam.position.set(Math.sin(t.current * 61) * amp, Math.cos(t.current * 53) * amp, 5);
    const targetFov = 65 + (fx.dashing ? 7 : 0);
    if (Math.abs(cam.fov - targetFov) > 0.02) {
      cam.fov += (targetFov - cam.fov) * Math.min(1, step * 7);
      cam.updateProjectionMatrix();
    }
  });
  return null;
});

// Pooled effects: one preallocated particle buffer (20 bursts x 42) plus a
// ring pool for shockwaves. Kills enqueue events on entities.effects;
// nothing allocates, clones or disposes in the hot path.
const BURSTS = 20;
const PER_BURST = 42;
const RINGS = 10;

export const EffectsPool = memo(function EffectsPool({ entities, frozen }) {
  const ringRefs = useRef([]);
  const pool = useMemo(() => {
    const pos = new Float32Array(BURSTS * PER_BURST * 3);
    const col = new Float32Array(BURSTS * PER_BURST * 3);
    pos.fill(9999); // park off-screen
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return {
      geo,
      vel: new Float32Array(BURSTS * PER_BURST * 3),
      origin: new Float32Array(BURSTS * 3),
      age: new Float32Array(BURSTS).fill(99),
      cursor: 0,
      rings: Array.from({ length: RINGS }, () => ({ age: 99, pos: [0, 0, -99], power: 1, color: new THREE.Color('#ffffff') })),
      ringCursor: 0,
    };
  }, []);
  useEffect(() => () => pool.geo.dispose(), [pool]);

  useFrame((_, dt) => {
    if (frozen) return;
    const step = Math.min(dt, 0.05);
    const queue = entities.current.effects;
    if (queue && queue.length) {
      const colAttr = pool.geo.attributes.color.array;
      const tmp = new THREE.Color();
      for (const ev of queue) {
        const b = pool.cursor;
        pool.cursor = (pool.cursor + 1) % BURSTS;
        pool.age[b] = 0;
        pool.origin.set(ev.pos, b * 3);
        tmp.set(ev.color);
        for (let i = 0; i < PER_BURST; i++) {
          const o = (b * PER_BURST + i) * 3;
          const x = Math.random() * 2 - 1; const y = Math.random() * 2 - 1; const z = Math.random() * 2 - 1;
          const len = Math.hypot(x, y, z) || 1;
          const sp = (1.7 + Math.random() * 3.6) * (ev.power || 1);
          pool.vel[o] = (x / len) * sp; pool.vel[o + 1] = (y / len) * sp; pool.vel[o + 2] = (z / len) * sp + 1.2;
          const fade = 0.55 + Math.random() * 0.75;
          colAttr[o] = tmp.r * fade + 0.35; colAttr[o + 1] = tmp.g * fade + 0.28; colAttr[o + 2] = tmp.b * fade + 0.22;
        }
        const r = pool.rings[pool.ringCursor];
        pool.ringCursor = (pool.ringCursor + 1) % RINGS;
        r.age = 0; r.pos = ev.pos; r.color.set(ev.color); r.power = ev.power || 1;
      }
      queue.length = 0;
      pool.geo.attributes.color.needsUpdate = true;
    }
    const pos = pool.geo.attributes.position.array;
    for (let b = 0; b < BURSTS; b++) {
      if (pool.age[b] > 0.8) continue;
      pool.age[b] += step;
      const drag = Math.max(0, 1 - pool.age[b] * 1.6);
      for (let i = 0; i < PER_BURST; i++) {
        const o = (b * PER_BURST + i) * 3;
        if (pool.age[b] > 0.8) { pos[o] = pos[o + 1] = pos[o + 2] = 9999; continue; }
        pos[o] = pool.origin[b * 3] + pool.vel[o] * pool.age[b] * drag;
        pos[o + 1] = pool.origin[b * 3 + 1] + pool.vel[o + 1] * pool.age[b] * drag;
        pos[o + 2] = pool.origin[b * 3 + 2] + pool.vel[o + 2] * pool.age[b] * drag;
      }
    }
    pool.geo.attributes.position.needsUpdate = true;
    pool.rings.forEach((r, i) => {
      const mesh = ringRefs.current[i];
      if (!mesh) return;
      if (r.age > 0.55) { mesh.visible = false; return; }
      r.age += step;
      const k = Math.min(1, r.age / 0.55);
      mesh.visible = true;
      mesh.position.set(r.pos[0], r.pos[1], r.pos[2]);
      const sc = (0.3 + k * 2.6) * (r.power || 1);
      mesh.scale.set(sc, sc, 1);
      mesh.material.color.copy(r.color);
      mesh.material.opacity = 0.85 * (1 - k) * (1 - k);
    });
  });

  return (
    <group>
      <points geometry={pool.geo} frustumCulled={false}>
        <pointsMaterial size={0.12} map={glowTexture()} vertexColors transparent opacity={0.95}
          depthWrite={false} blending={THREE.AdditiveBlending} sizeAttenuation fog={false} />
      </points>
      {Array.from({ length: RINGS }).map((_, i) => (
        <mesh key={i} ref={(m) => { ringRefs.current[i] = m; }} visible={false}>
          <ringGeometry args={[0.82, 1, 40]} />
          <meshBasicMaterial transparent opacity={0} side={THREE.DoubleSide} depthWrite={false}
            blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
        </mesh>
      ))}
    </group>
  );
});

// ---------------------------------------------------------------------------
// Cinematic layers (ten-layer pass): PMREM environment (ambient GI approx +
// metal reflections), instanced distant asteroid field (geometry depth in
// ONE draw call), near dust motes for parallax volume, and a warm god-glow
// sprite at the black hole. All pooled/preallocated, quality-gated.
// ---------------------------------------------------------------------------

export const CinematicEnv = memo(function CinematicEnv({ quality }) {
  const scene = useThree((s) => s.scene);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    if (quality === 'low') return undefined;
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = makeSpaceEnvTexture();
    const rt = pmrem.fromEquirectangular(envTex);
    scene.environment = rt.texture;
    scene.environmentIntensity = 0.55;
    return () => {
      scene.environment = null;
      rt.dispose();
      envTex.dispose();
      pmrem.dispose();
    };
  }, [scene, gl, quality]);
  return null;
});

const FIELD_COUNT = { cinematic: 220, balanced: 130, low: 0 };
export const DistantField = memo(function DistantField({ fxRef, frozen, quality }) {
  const count = FIELD_COUNT[quality] ?? 130;
  const ref = useRef();
  const data = useMemo(() => {
    const items = [];
    let s = 13579;
    const rand = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 220; i++) {
      const side = rand() < 0.5 ? -1 : 1;
      items.push({
        x: side * (7 + rand() * 26), y: (rand() - 0.5) * 22,
        z: 4 - rand() * 70, scale: 0.35 + rand() * 1.9,
        rx: rand() * 6.28, ry: rand() * 6.28, spin: (rand() - 0.5) * 0.35,
      });
    }
    return items;
  }, []);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame((_, dt) => {
    if (!ref.current || frozen || count === 0) return;
    const step = Math.min(dt, 0.05) * fxRef.current.speed;
    for (let i = 0; i < count; i++) {
      const it = data[i];
      it.z += step * 3.2;
      it.ry += step * it.spin;
      if (it.z > 6) it.z -= 72;
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rx, it.ry, 0);
      dummy.scale.setScalar(it.scale);
      dummy.updateMatrix();
      ref.current.setMatrixAt(i, dummy.matrix);
    }
    ref.current.instanceMatrix.needsUpdate = true;
  });
  if (count === 0) return null;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} frustumCulled={false}>
      <icosahedronGeometry args={[1, 1]} />
      <meshStandardMaterial color="#5d4a3c" roughness={0.97} metalness={0.03} flatShading />
    </instancedMesh>
  );
});

export const DustMotes = memo(function DustMotes({ fxRef, frozen, quality }) {
  const count = quality === 'cinematic' ? 420 : quality === 'balanced' ? 220 : 0;
  const geo = useMemo(() => {
    const pos = new Float32Array(420 * 3);
    for (let i = 0; i < 420; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 17;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 10;
      pos[i * 3 + 2] = 5 - Math.random() * 34;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return g;
  }, []);
  useEffect(() => () => geo.dispose(), [geo]);
  useFrame((_, dt) => {
    if (frozen || count === 0) return;
    const pos = geo.attributes.position.array;
    const dz = Math.min(dt, 0.05) * 13 * fxRef.current.speed;
    for (let i = 0; i < count; i++) {
      pos[i * 3 + 2] += dz;
      if (pos[i * 3 + 2] > 5.5) pos[i * 3 + 2] -= 34;
    }
    geo.attributes.position.needsUpdate = true;
  });
  if (count === 0) return null;
  return (
    <points geometry={geo} frustumCulled={false}>
      <pointsMaterial size={0.035} map={glowTexture()} color="#cfe4ff" transparent
        opacity={0.5} depthWrite={false} blending={THREE.AdditiveBlending} sizeAttenuation fog={false} />
    </points>
  );
});

// Warm volumetric-feel glow anchored on the black hole + a faint cool
// counter-glow: sells depth/light direction without a volumetrics pass.
export const LightGlow = memo(function LightGlow({ quality }) {
  if (quality === 'low') return null;
  return (
    <group>
      <sprite position={[6.8, 2.6, -31]} scale={[26, 17, 1]}>
        <spriteMaterial map={glowTexture()} color="#ff9a4d" transparent opacity={0.16}
          depthWrite={false} blending={THREE.AdditiveBlending} fog={false} />
      </sprite>
      <sprite position={[-14, -7, -38]} scale={[30, 20, 1]}>
        <spriteMaterial map={glowTexture()} color="#2b5aa8" transparent opacity={0.12}
          depthWrite={false} blending={THREE.AdditiveBlending} fog={false} />
      </sprite>
    </group>
  );
});
