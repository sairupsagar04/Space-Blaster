import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { EffectComposer, Bloom, Vignette, ChromaticAberration } from '@react-three/postprocessing';
import * as THREE from 'three';
import { sfx } from './game/audio.js';
import { rayFromNdc, chooseAimPoint } from './game/aim.js';
import { advanceFixed, stepHeat, addShotHeat, stepDash, triggerDash, dashCharge, stepShip, sweptDistance, isGraze, GRAZE_POINTS, effectiveDifficulty, spawnInterval, speedMultiplier, pickEnemyType, DASH_SPEED } from './game/sim.js';
import { StarLayers, Nebula, CameraRig, EffectsPool, CinematicEnv, DistantField, DustMotes, LightGlow } from './scene/Environment.jsx';
import { getRockMaps, getHullMaps } from './scene/cinematic.js';
import { glowTexture } from './game/glowTexture.js';

// ---------------------------------------------------------------------------
// Gargantua — analytic shader black hole. A camera-facing quad renders the
// shadow, photon ring, Doppler-beamed turbulent accretion disk, and the
// gravitationally lensed far side of the disk arcing over/under the shadow
// (the Interstellar signature), plus a faint Einstein-ring star distortion.
// Sparse 3D embers add parallax depth. No torus/rings — those read as Saturn.
// ---------------------------------------------------------------------------
const BH_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BH_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;

  float hash(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.55;
    for (int i = 0; i < OCTAVES; i++) {
      v += amp * noise(p);
      p = p * 2.13 + vec2(17.3, 9.1);
      amp *= 0.5;
    }
    return v;
  }
  // Blackbody-ish ramp: deep red -> orange -> gold -> white-hot.
  vec3 heatColor(float t) {
    vec3 c = mix(vec3(0.35, 0.05, 0.01), vec3(0.85, 0.28, 0.03), smoothstep(0.0, 0.45, t));
    c = mix(c, vec3(1.0, 0.62, 0.16), smoothstep(0.45, 0.75, t));
    c = mix(c, vec3(1.0, 0.90, 0.68), smoothstep(0.75, 0.97, t));
    return c;
  }
  // Turbulent disk emission at polar coords. Differential rotation: inner
  // material orbits faster (Kepler), shearing the noise into streaks.
  // Seamless in angle via cos/sin embedding.
  vec3 diskEmission(float r, float theta, float doppler) {
    float omega = uTime * 0.85 / pow(max(r, 1.05), 1.5);
    float th = theta + omega;
    vec2 circ = vec2(cos(th), sin(th));
    float streak = fbm(circ * 2.1 + vec2(log(r) * 5.5, -uTime * 0.05));
    float fine = fbm(circ * 5.5 + vec2(log(r) * 14.0, uTime * 0.08));
    float turb = 0.45 + 0.85 * streak + 0.55 * fine;
    // Temperature falls with radius; inner rim is white-hot.
    float heat = clamp(1.65 - (r - 1.3) * 0.42, 0.05, 1.0);
    vec3 col = heatColor(heat);
    // Doppler beaming: approaching side brighter + bluer, receding dimmer + redder.
    col *= 0.55 + 1.55 * doppler;
    col = mix(col, col * vec3(0.92, 0.98, 1.18), doppler * 0.55);
    col = mix(col, col * vec3(1.10, 0.72, 0.55), (1.0 - doppler) * 0.45);
    float radial = exp(-max(r - 1.55, 0.0) * 0.85) * smoothstep(1.28, 1.48, r);
    return col * turb * radial * 1.9;
  }
  float starLayer(vec2 p, float scale) {
    vec2 g = p * scale;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float h = hash(id);
    if (h < 0.82) return 0.0;
    vec2 offs = vec2(hash(id + 7.0), hash(id + 13.0)) - 0.5;
    float d = length(f - offs * 0.7);
    return smoothstep(0.10, 0.0, d) * (0.4 + 0.6 * hash(id + 3.0));
  }

  void main() {
    // p in units of shadow radius. Quad spans 7.4 x 4.6 radii.
    vec2 p = vec2((vUv.x - 0.5) * 7.4, (vUv.y - 0.5) * 4.6);
    float r = length(p);
    float theta = atan(p.y, p.x);
    vec3 col = vec3(0.0);
    float alpha = 0.0;

    // --- Lensed background stars: radial distortion + Einstein ring glow ---
    vec2 lp = p * (1.0 + 0.55 / (r * r + 0.35));
    float stars = starLayer(lp, 3.0) + 0.6 * starLayer(lp + 4.7, 5.5);
    float einstein = exp(-pow(r - 1.38, 2.0) * 7.0);
    col += vec3(0.75, 0.85, 1.0) * stars * (0.25 + 1.3 * einstein);
    alpha = max(alpha, clamp(stars * (0.3 + einstein), 0.0, 0.85));
    // Warm ambient glow, tightly bound to the hole (not a sphere shell).
    float glow = exp(-r * 1.35) * 0.35;
    col += vec3(1.0, 0.55, 0.18) * glow;
    alpha = max(alpha, glow * 0.8);

    // --- Lensed far side of the disk: arcs over (thick) and under (thin) ---
    float rl = length(vec2(p.x * 0.94, p.y));
    float sideFade = smoothstep(0.03, 0.55, abs(p.y)) * smoothstep(2.6, 1.9, abs(p.x));
    float dopplerArc = clamp(0.5 - p.x / max(rl, 0.001) * 0.5, 0.0, 1.0);
    float topBand = smoothstep(1.08, 1.30, rl) * smoothstep(1.80, 1.45, rl) * step(0.0, p.y);
    float botBand = smoothstep(1.06, 1.22, rl) * smoothstep(1.52, 1.32, rl) * step(p.y, 0.0);
    float arcMask = (topBand + botBand * 0.75) * sideFade;
    if (arcMask > 0.001) {
      vec3 arc = diskEmission(rl + 0.55, theta, dopplerArc) * arcMask * 0.95;
      col += arc;
      alpha = max(alpha, clamp(arcMask * 1.15, 0.0, 0.97));
    }

    // --- Direct disk, far half (behind the shadow, visible at the sides) ---
    float doppler = clamp(0.5 - p.x / max(abs(p.x) + 0.9, 0.001) * 0.62, 0.0, 1.0);
    float rEff = length(vec2(p.x, p.y * 2.3));
    float xFade = smoothstep(3.55, 2.95, abs(p.x));
    float backCenter = 0.04 - 0.03 * exp(-pow(p.x / 1.6, 2.0));
    float backBand = exp(-pow((p.y - backCenter) / 0.11, 2.0)) * xFade
      * smoothstep(0.85, 1.45, abs(p.x));
    if (backBand > 0.001) {
      col += diskEmission(max(rEff, 1.35), theta, doppler) * backBand * 0.8;
      alpha = max(alpha, clamp(backBand * 1.05, 0.0, 0.97));
    }

    // --- Event horizon shadow: pure black, occludes everything behind ---
    float shadow = smoothstep(1.02, 0.985, r);
    col = mix(col, vec3(0.0), shadow);
    alpha = max(alpha, shadow);

    // --- Photon ring: razor-thin bright ring + faint secondary ---
    float ring = exp(-pow((r - 1.075) / 0.022, 2.0));
    float ring2 = exp(-pow((r - 1.16) / 0.045, 2.0)) * 0.35;
    float ringDoppler = 0.65 + 0.7 * clamp(0.5 - p.x / max(r, 0.001) * 0.5, 0.0, 1.0);
    col += vec3(1.0, 0.88, 0.66) * (ring * 2.6 + ring2) * ringDoppler;
    alpha = max(alpha, clamp(ring + ring2, 0.0, 1.0));

    // --- Direct disk, near half: crosses in front of the shadow's lower
    //     limb, dipping around it — the Gargantua foreground band. ---
    float frontCenter = -0.80 * exp(-pow(p.x / 1.55, 2.0)) - 0.02;
    float thickness = 0.085 + 0.055 * smoothstep(0.0, 3.2, abs(p.x));
    float frontBand = exp(-pow((p.y - frontCenter) / thickness, 2.0)) * xFade;
    if (frontBand > 0.001) {
      vec3 front = diskEmission(max(rEff, 1.38), theta, doppler) * frontBand;
      col += front;
      alpha = max(alpha, clamp(frontBand * 1.2, 0.0, 0.98));
    }

    if (alpha < 0.003) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const BlackHole = memo(function BlackHole({ position = [6.8, 2.6, -30], radius = 3.6 }) {
  const quadRef = useRef();
  const matRef = useRef();
  const timeRef = useRef(0);

  const { reduced, lowQuality } = useMemo(() => {
    if (typeof window === 'undefined') return { reduced: false, lowQuality: false };
    return {
      reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      lowQuality:
        window.matchMedia('(pointer: coarse)').matches ||
        window.innerWidth < 760 ||
        (navigator.hardwareConcurrency || 8) <= 4,
    };
  }, []);

  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);
  const fragmentShader = useMemo(
    () => BH_FRAGMENT.replace('OCTAVES', lowQuality ? '2' : '3'),
    [lowQuality],
  );

  // Sparse embers for parallax depth; colour updated per-frame for Doppler.
  const COUNT = lowQuality ? 240 : 500;
  const emberGeo = useMemo(() => {
    const pos = new Float32Array(COUNT * 3);
    const col = new Float32Array(COUNT * 3);
    const meta = [];
    for (let i = 0; i < COUNT; i++) {
      const rr = radius * (1.42 + Math.pow(Math.random(), 1.7) * 1.95);
      meta.push({ rr, a: Math.random() * Math.PI * 2, sp: 0.55 / Math.pow(rr / radius, 1.5), j: (Math.random() - 0.5) * 0.14 });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.userData = { meta };
    return geo;
  }, [radius, COUNT]);

  const sprite = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }, []);

  useFrame((state, dt) => {
    const step = Math.min(dt, 0.05) * (reduced ? 0.06 : 1);
    timeRef.current += step;
    if (matRef.current) matRef.current.uniforms.uTime.value = timeRef.current;
    if (quadRef.current) quadRef.current.lookAt(state.camera.position);

    const pos = emberGeo.attributes.position.array;
    const col = emberGeo.attributes.color.array;
    const { meta } = emberGeo.userData;
    for (let i = 0; i < meta.length; i++) {
      const p = meta[i];
      p.a += p.sp * step;
      const cos = Math.cos(p.a);
      const sin = Math.sin(p.a);
      const x = cos * p.rr;
      let y;
      let z = sin * p.rr * 0.22;
      if (sin > 0) {
        // Near side: dip in front of the shadow's lower limb.
        y = sin * p.rr * 0.10 - radius * 0.80 * Math.exp(-Math.pow(x / (radius * 1.55), 2)) + p.j;
      } else if (Math.abs(x) < radius * 1.25) {
        // Far side behind the shadow: lensed up into the top arc.
        y = Math.sqrt(Math.max(0, Math.pow(radius * 1.42, 2) - x * x)) * 0.92 + p.j;
        z = -radius * 0.3;
      } else {
        y = sin * p.rr * 0.10 + radius * 0.06 + p.j;
      }
      const o = i * 3;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
      // Doppler: approaching (left) white-gold bright, receding deep orange
      // dim. Direct RGB writes — no per-ember array/SetHSL allocation.
      const doppler = 0.5 - cos * 0.5;
      const heat = Math.max(0, 1 - (p.rr / radius - 1.5) / 2.2);
      const bright = 0.35 + heat * 0.45 + doppler * 0.55;
      col[o] = bright;
      col[o + 1] = bright * (0.38 + heat * 0.30 + doppler * 0.22);
      col[o + 2] = bright * (0.10 + doppler * 0.38);
    }
    emberGeo.attributes.position.needsUpdate = true;
    emberGeo.attributes.color.needsUpdate = true;
  });

  return (
    <group position={position}>
      <mesh ref={quadRef} renderOrder={1}>
        <planeGeometry args={[radius * 7.4, radius * 4.6]} />
        <shaderMaterial
          ref={matRef}
          args={[{ uniforms, vertexShader: BH_VERTEX, fragmentShader, transparent: true, depthWrite: false }]}
        />
      </mesh>
      <points geometry={emberGeo} renderOrder={2}>
        <pointsMaterial
          size={0.085}
          map={sprite}
          vertexColors
          transparent
          opacity={0.85}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          sizeAttenuation
          fog={false}
        />
      </points>
      <pointLight color="#ffb066" intensity={260} distance={90} decay={1.8} />
    </group>
  );
});

// ---------------------------------------------------------------------------
// Player ship — built from primitives: swept hull, canopy, twin cannons,
// wing pods, engine glow. Banks and pitches with movement.
// ---------------------------------------------------------------------------
// Bullets converge on the rock under the crosshair (lead applied), or on
// the spawn plane when aiming at empty space — see game/aim.js. A fixed
// convergence plane only lines up at that one depth.
const PlayerShip = memo(function PlayerShip({ controlRef, playing, frozen, onFire, entities, hudRef, fxRef }) {
  const ship = useRef();
  const glowL = useRef();
  const glowR = useRef();
  const trailL = useRef();
  const trailR = useRef();
  const flashL = useRef();
  const flashR = useRef();
  const shieldMesh = useRef();
  const phys = useRef({ x: 0, y: -0.55, vx: 0, vy: 0 });
  const heatState = useRef({ heat: 0, overheated: false });
  const dashState = useRef({ dashT: 0, cooldown: 0 });
  const dashVel = useRef({ x: 0, y: 0 });
  const acc = useRef(0);
  const simTime = useRef(0);
  const lastShot = useRef(-Infinity);
  const flashT = useRef({ '-1': -9, 1: -9 });
  const barrel = useRef(1);
  const wasPlaying = useRef(false);
  const overheatWarned = useRef(false);

  useFrame((state, dt) => {
    if (!ship.current || frozen) return;
    if (playing && !wasPlaying.current) {
      // Fresh trigger + systems on resume/restart: first shot immediate,
      // no heat/dash state carried across pause.
      lastShot.current = -Infinity;
      heatState.current = { heat: 0, overheated: false };
      dashState.current = { dashT: 0, cooldown: 0 };
      controlRef.current.dashQueued = false;
    }
    wasPlaying.current = playing;
    const c = controlRef.current;
    const frameDt = Math.min(dt, 0.05);
    // Hit-stop: brief slow-motion on kills/breaches (fxRef set by World).
    const scale = performance.now() < fxRef.current.hitStopUntil ? 0.14 : 1;

    const useHand = c.handActive;
    const ix = useHand ? c.handX : c.touchAimActive ? c.touchAimX : c.mouseX;
    const iy = useHand ? c.handY : c.touchAimActive ? c.touchAimY : c.mouseY;
    const aspect = state.viewport.aspect || 1.78;
    const maxX = Math.min(2.6, 1.34 * aspect * 0.72);

    // Fixed-timestep physics (120 Hz): identical trajectory at any refresh
    // rate. WASD integrates a virtual stick inside the same fixed steps.
    acc.current = advanceFixed(acc.current, frameDt * scale, (h) => {
      simTime.current += h;
      const kx = (c.keys.has('KeyD') || c.keys.has('ArrowRight') ? 1 : 0) - (c.keys.has('KeyA') || c.keys.has('ArrowLeft') ? 1 : 0);
      const ky = (c.keys.has('KeyW') || c.keys.has('ArrowUp') ? 1 : 0) - (c.keys.has('KeyS') || c.keys.has('ArrowDown') ? 1 : 0);
      if (kx || ky) {
        c.keyX = THREE.MathUtils.clamp(c.keyX + kx * h * 2.4, -1, 1);
        c.keyY = THREE.MathUtils.clamp(c.keyY + ky * h * 2.4, -1, 1);
        c.mouseX = c.keyX; c.mouseY = c.keyY;
      }
      // Steer target: virtual joystick (mobile) overrides aim-follow.
      const sx = c.joyActive ? c.joyX : THREE.MathUtils.clamp(ix, -1, 1);
      const sy = c.joyActive ? c.joyY : THREE.MathUtils.clamp(iy, -1, 1);
      const target = { x: sx * maxX, y: sy * 0.95 - 0.55 };
      stepDash(dashState.current, h);
      stepHeat(heatState.current, h);
      // Dash impulse decays through the spring as extra acceleration.
      const dv = dashState.current.dashT > 0 ? dashVel.current : null;
      stepShip(phys.current, target, h, dv ? { x: dv.x * 14, y: dv.y * 14 } : null);
      phys.current.x = THREE.MathUtils.clamp(phys.current.x, -maxX - 0.4, maxX + 0.4);
      phys.current.y = THREE.MathUtils.clamp(phys.current.y, -1.65, 0.75);
    });

    // Dash trigger (Shift / E / BOOST button): burst along current steer
    // direction, or straight ahead (pure speed) if steering is neutral.
    if (playing && c.dashQueued) {
      c.dashQueued = false;
      if (triggerDash(dashState.current)) {
        const sx = c.joyActive ? c.joyX : ix;
        const sy = c.joyActive ? c.joyY : iy;
        const len = Math.hypot(sx, sy);
        dashVel.current = len > 0.18
          ? { x: (sx / len) * DASH_SPEED * 0.42, y: (sy / len) * DASH_SPEED * 0.42 }
          : { x: 0, y: 0 };
        fxRef.current.shake = Math.max(fxRef.current.shake, 0.35);
        sfx.dash();
      }
    }
    const dashing = dashState.current.dashT > 0;
    fxRef.current.dashing = dashing;
    // Forward speed feel: starfield/nebula stream faster while dashing,
    // gentle cruise otherwise; menu idles slow.
    const targetSpeed = playing ? (dashing ? 3.1 : 1) : 0.32;
    fxRef.current.speed += (targetSpeed - fxRef.current.speed) * Math.min(1, frameDt * 5);

    const p = phys.current;
    ship.current.position.x = p.x;
    ship.current.position.y = p.y;
    ship.current.position.z = 2.9 + Math.sin(state.clock.elapsedTime * 1.6) * 0.045 - (dashing ? 0.22 : 0);
    // Banking/pitch from real velocity — the ship leans into movement.
    ship.current.rotation.z = THREE.MathUtils.lerp(ship.current.rotation.z, THREE.MathUtils.clamp(-p.vx * 0.14, -0.7, 0.7), 0.18);
    ship.current.rotation.x = THREE.MathUtils.lerp(ship.current.rotation.x, THREE.MathUtils.clamp(p.vy * 0.06, -0.35, 0.35), 0.18);
    ship.current.rotation.y = THREE.MathUtils.lerp(ship.current.rotation.y, THREE.MathUtils.clamp(-p.vx * 0.045, -0.3, 0.3), 0.18);

    const firingWanted = playing && (c.handFiring || c.mouseFiring || c.keyFiring || c.touchFiring);
    const firing = firingWanted && !heatState.current.overheated;
    const flicker = 2.6 + Math.sin(state.clock.elapsedTime * 42) * 0.7 + (firing ? 1.6 : 0) + (dashing ? 2.4 : 0);
    if (glowL.current) glowL.current.material.emissiveIntensity = flicker;
    if (glowR.current) glowR.current.material.emissiveIntensity = flicker;
    const trailScale = dashing ? 2.6 : firing ? 1.35 : 1;
    for (const tr of [trailL.current, trailR.current]) {
      if (!tr) continue;
      tr.scale.z += (trailScale - tr.scale.z) * Math.min(1, frameDt * 10);
      tr.material.opacity = dashing ? 0.55 : 0.32;
    }
    // Muzzle flashes decay in ~60 ms.
    for (const [ref, side] of [[flashL, -1], [flashR, 1]]) {
      if (!ref.current) continue;
      const age = simTime.current - flashT.current[side];
      const k = Math.max(0, 1 - age / 0.07);
      ref.current.visible = k > 0;
      const sc = 0.25 + (1 - k) * 0.85;
      ref.current.scale.set(sc, sc, 1);
      ref.current.material.opacity = k * 0.95;
    }
    // Shield bubble: visible while the shield is charged and ready.
    if (shieldMesh.current) {
      const ready = hudRef.current.shield >= 0.999;
      shieldMesh.current.visible = ready && playing;
      if (ready) {
        shieldMesh.current.material.opacity = 0.10 + 0.05 * Math.sin(state.clock.elapsedTime * 3.2);
        shieldMesh.current.rotation.y += frameDt * 0.7;
        shieldMesh.current.rotation.x += frameDt * 0.23;
      }
    }
    // HUD telemetry (DOM bars read this in App's RAF — no React re-render).
    hudRef.current.heat = heatState.current.heat / 100;
    hudRef.current.overheated = heatState.current.overheated;
    hudRef.current.dash = dashCharge(dashState.current);
    hudRef.current.dashing = dashing;
    hudRef.current.speed = fxRef.current.speed;

    if (heatState.current.overheated && !overheatWarned.current) {
      overheatWarned.current = true;
      sfx.overheat();
    }
    if (!heatState.current.overheated) overheatWarned.current = false;

    if (firing && simTime.current - lastShot.current > 0.13) {
      lastShot.current = simTime.current;
      barrel.current *= -1;
      flashT.current[barrel.current] = simTime.current;
      addShotHeat(heatState.current);
      // Crosshair ray from the same NDC the DOM crosshair is drawn at,
      // using the live camera fov/aspect/position. Converge on the rock
      // under the crosshair (with lead) so the tracer crosses the
      // crosshair at the rock's depth, not at one fixed plane.
      const cam = state.camera;
      const ray = rayFromNdc(
        THREE.MathUtils.clamp(ix, -1, 1), THREE.MathUtils.clamp(iy, -1, 1),
        cam.aspect, cam.fov, [cam.position.x, cam.position.y, cam.position.z],
      );
      const muzzle = [
        ship.current.position.x + barrel.current * 0.52,
        ship.current.position.y + 0.02,
        ship.current.position.z - 0.9,
      ];
      const rocks = entities.current.enemies.map((e) => ({
        pos: e.pos, radius: ENEMY_TYPES[e.type].radius,
        velZ: ENEMY_TYPES[e.type].speed * e.speedMul,
      }));
      const { aim } = chooseAimPoint(ray, muzzle, rocks);
      onFire(muzzle, aim);
      sfx.shoot();
    }
  });

  const hullMaps = getHullMaps();
  const hull = <meshStandardMaterial color="#232f47" metalness={0.88} roughness={0.34}
    normalMap={hullMaps.normalMap} normalScale={[0.55, 0.55]}
    roughnessMap={hullMaps.roughnessMap} envMapIntensity={1.25} />;
  const dark = <meshStandardMaterial color="#0b0f1a" metalness={0.7} roughness={0.45} />;
  const trim = <meshStandardMaterial color="#c9a86a" metalness={0.95} roughness={0.22} envMapIntensity={1.5} />;

  return (
    <group ref={ship} position={[0, -0.55, 2.9]}>
      {/* main hull — tapered fuselage */}
      <mesh rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.62]}>
        <coneGeometry args={[0.34, 1.9, 6]} />
        {hull}
      </mesh>
      <mesh position={[0, -0.02, 0.55]}>
        <boxGeometry args={[0.52, 0.30, 0.9]} />
        {hull}
      </mesh>
      {/* canopy */}
      <mesh position={[0, 0.17, 0.18]} scale={[0.72, 0.55, 1.5]}>
        <sphereGeometry args={[0.24, 24, 18]} />
        <meshStandardMaterial color="#0e2a3a" metalness={0.4} roughness={0.08} emissive="#0a3d52" emissiveIntensity={0.7} />
      </mesh>
      {/* gold spine trim */}
      <mesh position={[0, 0.16, 0.62]}>
        <boxGeometry args={[0.07, 0.035, 0.85]} />
        {trim}
      </mesh>
      {/* swept wings */}
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[s * 0.62, -0.06, 0.52]} rotation={[0, s * -0.42, s * 0.10]}>
            <boxGeometry args={[0.95, 0.045, 0.42]} />
            {hull}
          </mesh>
          <mesh position={[s * 1.02, -0.01, 0.68]} rotation={[0, s * -0.42, s * 0.10]}>
            <boxGeometry args={[0.30, 0.03, 0.30]} />
            {trim}
          </mesh>
          {/* wing pod + cannon */}
          <mesh position={[s * 0.52, -0.05, 0.30]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.105, 0.13, 0.85, 12]} />
            {dark}
          </mesh>
          <mesh position={[s * 0.52, -0.05, -0.42]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.035, 0.045, 0.75, 10]} />
            <meshStandardMaterial color="#3a465e" metalness={0.95} roughness={0.18} />
          </mesh>
          <mesh position={[s * 0.52, -0.05, -0.82]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.055, 0.055, 0.10, 10]} />
            <meshStandardMaterial color="#67e8f9" emissive="#22d3ee" emissiveIntensity={2.4} toneMapped={false} />
          </mesh>
          {/* muzzle flash sprite at the cannon tip */}
          <sprite ref={s < 0 ? flashL : flashR} position={[s * 0.52, -0.05, -0.95]} visible={false}>
            <spriteMaterial map={glowTexture()} color="#ffd9a0" transparent opacity={0}
              depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
          </sprite>
          {/* engine glow + trail */}
          <mesh ref={s < 0 ? glowL : glowR} position={[s * 0.52, -0.05, 0.78]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.085, 0.045, 0.30, 12]} />
            <meshStandardMaterial color="#7dd3fc" emissive="#38bdf8" emissiveIntensity={3} toneMapped={false} transparent opacity={0.92} />
          </mesh>
          <mesh ref={s < 0 ? trailL : trailR} position={[s * 0.52, -0.05, 1.15]} rotation={[-Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.075, 0.85, 10, 1, true]} />
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.32} depthWrite={false}
              blending={THREE.AdditiveBlending} side={THREE.DoubleSide} toneMapped={false} fog={false} />
          </mesh>
        </group>
      ))}
      {/* tail fin */}
      <mesh position={[0, 0.24, 0.78]} rotation={[-0.35, 0, 0]}>
        <boxGeometry args={[0.035, 0.34, 0.42]} />
        {hull}
      </mesh>
      {/* shield bubble (charged state) */}
      <mesh ref={shieldMesh} visible={false}>
        <icosahedronGeometry args={[1.05, 2]} />
        <meshBasicMaterial color="#67e8f9" wireframe transparent opacity={0.12}
          depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
      </mesh>
      <pointLight color="#67e8f9" intensity={3.2} distance={5} position={[0, 0.3, 0.6]} />
    </group>
  );
});

// ---------------------------------------------------------------------------
// Enemies — three classes. State lives in refs; meshes are pooled by React
// keys but positions update imperatively at frame rate.
// ---------------------------------------------------------------------------
const ENEMY_TYPES = {
  // Rock tints keep classes readable; beacon colour is the class signal.
  drone: { hp: 1, speed: 3.4, radius: 0.55, score: 100, rock: '#8a6a52', rockDark: '#4a382a', emissive: '#ea580c' },
  dart: { hp: 1, speed: 5.6, radius: 0.42, score: 150, rock: '#9a6a63', rockDark: '#54383a', emissive: '#db2777' },
  tank: { hp: 4, speed: 1.9, radius: 0.95, score: 300, rock: '#7d5a4e', rockDark: '#3e2a26', emissive: '#b91c1c' },
};

// Seeded 3D value noise -> fbm, for asteroid surface displacement.
function hash3(x, y, z, seed) {
  let h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 19.19) * 43758.5453;
  return h - Math.floor(h);
}
function noise3(x, y, z, seed) {
  const xi = Math.floor(x); const yi = Math.floor(y); const zi = Math.floor(z);
  const xf = x - xi; const yf = y - yi; const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf); const v = yf * yf * (3 - 2 * yf); const w = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash3(xi, yi, zi, seed), hash3(xi + 1, yi, zi, seed), u),
      l(hash3(xi, yi + 1, zi, seed), hash3(xi + 1, yi + 1, zi, seed), u), v),
    l(l(hash3(xi, yi, zi + 1, seed), hash3(xi + 1, yi, zi + 1, seed), u),
      l(hash3(xi, yi + 1, zi + 1, seed), hash3(xi + 1, yi + 1, zi + 1, seed), u), v),
    w,
  );
}
function fbm3(x, y, z, seed) {
  return 0.55 * noise3(x, y, z, seed)
    + 0.28 * noise3(x * 2.3, y * 2.3, z * 2.3, seed + 7)
    + 0.17 * noise3(x * 5.1, y * 5.1, z * 5.1, seed + 13);
}

// Irregular asteroid: displaced icosphere, fbm lumps + crater bowls with
// raised rims, per-vertex rock colour (dark in craters/crevices, dusty on
// highs). Flat shading gives the faceted regolith look under rim light.
function makeAsteroidGeometry(type, seed) {
  const t = ENEMY_TYPES[type];
  const baseR = type === 'tank' ? 0.82 : type === 'dart' ? 0.40 : 0.50;
  const geo = new THREE.IcosahedronGeometry(baseR, type === 'tank' ? 3 : 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const rock = new THREE.Color(t.rock);
  const dark = new THREE.Color(t.rockDark);
  const dust = new THREE.Color('#c8b096');
  const col = new THREE.Color();
  // Crater centres (seeded directions) with angular width + depth.
  const craters = [];
  for (let i = 0; i < 6; i++) {
    const a = hash3(i, 3, 9, seed) * Math.PI * 2;
    const b = Math.acos(2 * hash3(i, 5, 1, seed) - 1);
    craters.push({
      dir: new THREE.Vector3(Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)),
      width: 0.28 + hash3(i, 8, 2, seed) * 0.30,
      depth: 0.10 + hash3(i, 4, 6, seed) * 0.12,
    });
  }
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let disp = (fbm3(v.x * 1.9 + seed, v.y * 1.9, v.z * 1.9, seed) - 0.5) * 0.52
      + (fbm3(v.x * 5.5, v.y * 5.5 + seed, v.z * 5.5, seed + 3) - 0.5) * 0.16;
    let craterShade = 0;
    for (const c of craters) {
      const ang = Math.acos(THREE.MathUtils.clamp(v.dot(c.dir), -1, 1));
      const bowl = Math.exp(-Math.pow(ang / c.width, 2));
      const rim = Math.exp(-Math.pow((ang - c.width * 1.15) / (c.width * 0.38), 2));
      disp += -c.depth * bowl + c.depth * 0.45 * rim;
      craterShade = Math.max(craterShade, bowl);
    }
    const r = baseR * (1 + disp);
    // Slight non-spherical squash, seeded per rock.
    const squashY = 0.82 + hash3(1, 1, 1, seed) * 0.25;
    const stretchZ = type === 'dart' ? 1.55 : 1.0 + hash3(2, 2, 2, seed) * 0.3;
    pos.setXYZ(i, v.x * r, v.y * r * squashY, v.z * r * stretchZ);
    const grain = fbm3(v.x * 7 + seed, v.y * 7, v.z * 7, seed + 21);
    col.copy(dark).lerp(rock, THREE.MathUtils.clamp(0.35 + disp * 1.5 + grain * 0.45, 0, 1));
    col.lerp(dust, Math.max(0, disp - 0.08) * 0.9);
    col.multiplyScalar(1 - craterShade * 0.45);
    colors.set([col.r, col.g, col.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

// Pooled asteroid variants + shared materials, built once. Generating a
// fresh displaced geometry (and fresh materials) on every spawn hitched
// the frame; sharing also keeps program/shader state stable.
const ASTEROID_POOL = {};
const ROCK_MATERIALS = {};
const BEACON_MATERIALS = {};
function asteroidVariant(type, seed) {
  if (!ASTEROID_POOL[type]) {
    ASTEROID_POOL[type] = [11, 47, 83, 129].map((sd) => makeAsteroidGeometry(type, sd));
    const t = ENEMY_TYPES[type];
    const rockMaps = getRockMaps();
    ROCK_MATERIALS[type] = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.96, metalness: 0.04,
      normalMap: rockMaps.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: rockMaps.roughnessMap, envMapIntensity: 0.5,
      emissive: new THREE.Color(t.emissive), emissiveIntensity: 0.10,
    });
    BEACON_MATERIALS[type] = new THREE.MeshStandardMaterial({
      color: t.emissive, emissive: t.emissive, emissiveIntensity: 2.6, toneMapped: false,
    });
  }
  const pool = ASTEROID_POOL[type];
  return pool[Math.floor(Math.abs(seed) * 7) % pool.length];
}
const BEACON_GEO = new THREE.SphereGeometry(0.055, 10, 8);

const Enemy = memo(function Enemy({ data, frozen }) {
  const ref = useRef();
  const rockRef = useRef();
  const beaconRef = useRef();
  data.ref = ref;
  const t = ENEMY_TYPES[data.type];
  const seed = data.seed ?? 1;
  const geometry = asteroidVariant(data.type, seed);
  const tumble = useMemo(() => ({
    x: 0.25 + hash3(1, 7, 3, seed) * 0.7,
    y: 0.35 + hash3(4, 2, 8, seed) * 0.9,
    z: 0.15 + hash3(9, 1, 5, seed) * 0.5,
  }), [seed]);
  const telegraphRef = useRef();
  useFrame((state, dt) => {
    if (!ref.current || data.dead || frozen) return;
    const step = Math.min(dt, 0.05);
    ref.current.position.set(data.pos.x, data.pos.y, data.pos.z);
    // Spawn telegraph: contracting warning ring for the first 0.7 s so a
    // rock never appears without a readable cue at the spawn plane.
    if (telegraphRef.current) {
      const age = data.age || 0;
      const k = age / 0.7;
      telegraphRef.current.visible = k < 1;
      if (k < 1) {
        const sc = t.radius * (2.6 - k * 1.5);
        telegraphRef.current.scale.set(sc, sc, 1);
        telegraphRef.current.material.opacity = 0.9 * (1 - k);
        telegraphRef.current.rotation.z += step * 2.4;
      }
    }
    if (rockRef.current) {
      rockRef.current.rotation.x += step * tumble.x;
      rockRef.current.rotation.y += step * tumble.y;
      rockRef.current.rotation.z += step * tumble.z;
    }
    const flash = data.flash > 0 ? 1 : 0;
    if (data.flash > 0) data.flash -= dt;
    ref.current.scale.setScalar(1 + flash * 0.18);
    if (beaconRef.current) {
      const pulse = 0.8 + 0.45 * Math.sin(state.clock.elapsedTime * 5 + data.phase * 4);
      beaconRef.current.scale.setScalar(pulse);
    }
  });
  return (
    <group ref={ref} position={[data.pos.x, data.pos.y, data.pos.z]}>
      <mesh ref={rockRef} geometry={geometry} material={ROCK_MATERIALS[data.type]} castShadow receiveShadow />
      {/* Class beacon: small pulsing mineral light embedded in the rock,
          replaces the old torus rings. Colour = class (legend in menu). */}
      <mesh ref={beaconRef} position={[0, t.radius * 0.55, t.radius * 0.55]}
        geometry={BEACON_GEO} material={BEACON_MATERIALS[data.type]} />
      <mesh ref={telegraphRef}>
        <ringGeometry args={[0.86, 1, 36]} />
        <meshBasicMaterial color={t.emissive} transparent opacity={0.9} side={THREE.DoubleSide}
          depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false} />
      </mesh>
      {/* No per-enemy pointLight: a changing light count forces three.js
          to recompile every standard material's shader on spawn/death —
          that was the visible freeze. Beacon emissive carries the class. */}
    </group>
  );
});

const LASER_GEO = new THREE.CylinderGeometry(0.022, 0.022, 1.35, 6);
const LASER_MAT = new THREE.MeshBasicMaterial({ color: '#ff4d7e', toneMapped: false });

const Laser = memo(function Laser({ data, frozen }) {
  const ref = useRef();
  data.ref = ref;
  // Cylinder axis is Y; orient it along the velocity so the tracer points
  // exactly where it travels (toward the crosshair aim point).
  const quaternion = useMemo(() => {
    const dir = new THREE.Vector3(data.vel.x, data.vel.y, data.vel.z).normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }, [data.vel]);
  useFrame(() => {
    if (!ref.current || data.dead || frozen) return;
    ref.current.position.set(data.pos.x, data.pos.y, data.pos.z);
  });
  return (
    <mesh ref={ref} position={[data.pos.x, data.pos.y, data.pos.z]} quaternion={quaternion}
      geometry={LASER_GEO} material={LASER_MAT} />
  );
});

// ---------------------------------------------------------------------------
// World simulation: spawning, movement, collision, breaches. Centralised
// here (not per-component) and stepped at a fixed 120 Hz, so gameplay is
// identical at 30/60/144 Hz and collision order is deterministic:
// move everything, then swept-test bullets against rocks.
// ---------------------------------------------------------------------------
function World({ playing, frozen, level, levelProgress, onKill, onBreach, onHit, onGraze, entities, setEntities, fxRef, hudRef }) {
  const spawnTimer = useRef(0);
  const idRef = useRef(1);
  const acc = useRef(0);
  const simTime = useRef(0);

  useFrame((_, dt) => {
    if (frozen) return;
    const scale = performance.now() < fxRef.current.hitStopUntil ? 0.14 : 1;
    let changed = false;

    acc.current = advanceFixed(acc.current, dt * scale, (h) => {
      simTime.current += h;
      const { lasers, enemies, effects } = entities.current;

      if (playing) {
        spawnTimer.current -= h;
        // Continuous difficulty: interval, speed and class mix all ramp
        // within the wave (levelProgress), so wave boundaries are
        // milestones, not cliffs. See sim.js effectiveDifficulty.
        const eff = effectiveDifficulty(level, levelProgress);
        const interval = spawnInterval(eff);
        if (spawnTimer.current <= 0 && enemies.length < 14) {
          spawnTimer.current = interval * (0.7 + Math.random() * 0.6);
          const type = pickEnemyType(Math.random(), eff);
          enemies.push({
            id: idRef.current++, type, hp: ENEMY_TYPES[type].hp, dead: false, flash: 0, age: 0,
            phase: Math.random() * Math.PI * 2,
            seed: Math.random() * 100,
            speedMul: speedMultiplier(eff),
            pos: { x: (Math.random() - 0.5) * 6.4, y: (Math.random() - 0.5) * 3.4 + 0.3, z: -26 },
          });
          changed = true;
        }
      }

      // Move rocks (forward flight: they stream toward the ship).
      for (const e of enemies) {
        if (e.dead) continue;
        e.age += h;
        e.pos.z += ENEMY_TYPES[e.type].speed * e.speedMul * h;
        if (e.type === 'dart') e.pos.x += Math.sin(simTime.current * 3.2 + e.phase) * h * 1.5;
      }
      // Move bullets, remembering the segment for swept collision.
      for (const l of lasers) {
        if (l.dead) continue;
        l.prev.x = l.pos.x; l.prev.y = l.pos.y; l.prev.z = l.pos.z;
        l.pos.x += l.vel.x * h;
        l.pos.y += l.vel.y * h;
        l.pos.z += l.vel.z * h;
      }

      // Swept segment vs sphere: fast diagonal tracers cannot tunnel
      // through a rock between steps, at any refresh rate.
      for (const laser of lasers) {
        if (laser.dead) continue;
        if (laser.pos.z < -30) { laser.dead = true; changed = true; continue; }
        let grazeCandidate = null;
        for (const enemy of enemies) {
          if (enemy.dead) continue;
          const r = ENEMY_TYPES[enemy.type].radius + 0.16;
          const dist = sweptDistance(laser.prev, laser.pos, enemy.pos);
          if (dist < r) {
            laser.dead = true;
            grazeCandidate = null;
            if (onHit) onHit();
            if (hudRef) hudRef.current.hitAt = performance.now(); // reticle hitmarker
            enemy.hp -= 1;
            enemy.flash = 0.12;
            changed = true;
            if (enemy.hp <= 0) {
              enemy.dead = true;
              effects.push({
                pos: [enemy.pos.x, enemy.pos.y, enemy.pos.z],
                color: ENEMY_TYPES[enemy.type].emissive,
                power: enemy.type === 'tank' ? 1.7 : 1,
              });
              // Hit-stop + micro shake: kills land with weight. Kill
              // sound plays in App, which owns the combo pitch.
              fxRef.current.hitStopUntil = performance.now() + (enemy.type === 'tank' ? 70 : 38);
              fxRef.current.shake = Math.max(fxRef.current.shake, enemy.type === 'tank' ? 0.8 : 0.4);
              onKill(ENEMY_TYPES[enemy.type].score, enemy.type);
            }
            break;
          }
          // Near-miss: remember the tightest shave this step; awarded
          // below only if the tracer hits nothing, once per tracer. The
          // past-plane check (segment start already beyond the rock along
          // travel direction) stops a head-on tracer collecting a graze
          // in the step before it actually hits.
          const pastPlane = (laser.prev.x - enemy.pos.x) * laser.vel.x
            + (laser.prev.y - enemy.pos.y) * laser.vel.y
            + (laser.prev.z - enemy.pos.z) * laser.vel.z > 0;
          if (!laser.grazed && pastPlane && isGraze(dist, r) && (!grazeCandidate || dist < grazeCandidate.dist)) {
            grazeCandidate = { enemy, dist };
          }
        }
        if (!laser.dead && grazeCandidate) {
          laser.grazed = true;
          const { enemy } = grazeCandidate;
          effects.push({
            pos: [enemy.pos.x, enemy.pos.y, enemy.pos.z],
            color: '#67e8f9',
            power: 0.35, // small cyan spark burst, not a kill explosion
          });
          if (hudRef) hudRef.current.grazeAt = performance.now();
          if (onGraze) onGraze(GRAZE_POINTS);
          sfx.graze();
        }
      }

      for (const enemy of enemies) {
        if (!enemy.dead && enemy.pos.z > 4.2) {
          enemy.dead = true;
          changed = true;
          if (playing) {
            fxRef.current.hitStopUntil = performance.now() + 80;
            fxRef.current.shake = 1;
            onBreach();
            sfx.breach();
          }
        }
      }
    });

    if (changed) {
      const cur = entities.current;
      entities.current = {
        lasers: cur.lasers.filter((l) => !l.dead),
        enemies: cur.enemies.filter((e) => !e.dead),
        effects: cur.effects,
      };
      setEntities({ ...entities.current });
    }
  });
  return null;
}

export default function GameScene({ controlRef, playing, level, levelProgress, onKill, onBreach, onShoot, onHit, onGraze, frozen, resetKey, hudRef, fxRef, quality = 'balanced' }) {
  // Entities live here, not in App: firing used to re-render the whole
  // HUD/App tree 8x/sec. Now only the scene re-renders, and memoised
  // Enemy/Laser/Ship/BlackHole children skip unless their props change.
  const entities = useRef({ lasers: [], enemies: [], effects: [] });
  const [, setEntities] = useState(entities.current);
  useEffect(() => {
    entities.current = { lasers: [], enemies: [], effects: [] };
    setEntities(entities.current);
  }, [resetKey]);
  // Pre-warm asteroid pools during the menu so first spawn of each type
  // doesn't generate 4 geometries mid-frame.
  useEffect(() => {
    const warm = () => { for (const t of Object.keys(ENEMY_TYPES)) asteroidVariant(t, 1); };
    if ('requestIdleCallback' in window) { const id = requestIdleCallback(warm); return () => cancelIdleCallback(id); }
    const id = setTimeout(warm, 50); return () => clearTimeout(id);
  }, []);

  // Responsive DPR: cap for perf (1.5 desktop / 1.25 coarse pointers),
  // recomputed on resize/orientation change. R3F resizes the drawing
  // buffer to the container; this keeps pixel cost bounded on phones.
  const computeDpr = useCallback(() => {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const cap = quality === 'cinematic' ? (coarse ? 1.5 : 1.75) : quality === 'low' ? 1 : (coarse ? 1.25 : 1.5);
    return Math.min(window.devicePixelRatio || 1, cap);
  }, [quality]);
  const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)));
  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setDpr((d) => {
        const next = computeDpr();
        return Math.abs(next - d) > 0.01 ? next : d;
      }));
    };
    onResize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, [computeDpr, quality]);

  const fire = useCallback((pos, aim) => {
    if (onShoot) onShoot();
    const dir = new THREE.Vector3(aim[0] - pos[0], aim[1] - pos[1], aim[2] - pos[2])
      .normalize().multiplyScalar(38);
    entities.current.lasers.push({
      id: Date.now() + Math.random(), dead: false,
      pos: { x: pos[0], y: pos[1], z: pos[2] },
      prev: { x: pos[0], y: pos[1], z: pos[2] },
      vel: { x: dir.x, y: dir.y, z: dir.z },
    });
    setEntities({ ...entities.current });
  }, [onShoot]);

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 10 }}>
      {/* frameloop stays 'always': switching out of 'never' can strand the
          R3F loop so resume renders nothing and shooting appears dead.
          Pause freezes simulation via the frozen prop instead. */}
      {/* No key={resetKey}: remounting Canvas tore down the WebGL context
          and recompiled every shader on each start/restart (a freeze).
          Entities reset via effect instead. */}
      <Canvas frameloop="always" shadows={quality === 'cinematic'} camera={{ position: [0, 0, 5], fov: 65 }}
        gl={{ antialias: false, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.12 }} dpr={dpr}>
        <color attach="background" args={['#04060c']} />
        <fog attach="fog" args={['#04060c', 18, 46]} />
        <hemisphereLight args={['#3a4a72', '#14100c', 0.55]} />
        <directionalLight position={[7, 6, 4]} intensity={2.6} color="#ffe3c2"
          castShadow={quality === 'cinematic'}
          shadow-mapSize={[1024, 1024]}
          shadow-camera-left={-7} shadow-camera-right={7}
          shadow-camera-top={5} shadow-camera-bottom={-5}
          shadow-camera-near={1} shadow-camera-far={30} shadow-bias={-0.0004} />
        <pointLight position={[-8, -4, 2]} color="#2b4a7a" intensity={40} distance={40} decay={1.8} />
        <CinematicEnv quality={quality} />
        <Nebula fxRef={fxRef} frozen={frozen} />
        <LightGlow quality={quality} />
        <DistantField fxRef={fxRef} frozen={frozen} quality={quality} />
        <StarLayers fxRef={fxRef} frozen={frozen} />
        <DustMotes fxRef={fxRef} frozen={frozen} quality={quality} />
        <BlackHole />
        <CameraRig fxRef={fxRef} frozen={frozen} />
        <World playing={playing} frozen={frozen} onHit={onHit} onGraze={onGraze} level={level} levelProgress={levelProgress} onKill={onKill} onBreach={onBreach} entities={entities} setEntities={setEntities} fxRef={fxRef} hudRef={hudRef} />
        {entities.current.lasers.map((l) => <Laser key={l.id} data={l} frozen={frozen} />)}
        {entities.current.enemies.map((e) => <Enemy key={e.id} data={e} frozen={frozen} />)}
        <EffectsPool entities={entities} frozen={frozen} />
        <PlayerShip controlRef={controlRef} playing={playing} frozen={frozen} onFire={fire} entities={entities} hudRef={hudRef} fxRef={fxRef} />
        <EffectComposer multisampling={0}>
          <Bloom intensity={quality === 'low' ? 0.9 : 1.35} luminanceThreshold={0.16} luminanceSmoothing={0.85} mipmapBlur />
          {quality === 'cinematic'
            ? <ChromaticAberration offset={[0.00045, 0.00045]} />
            : <></>}
          <Vignette eskil={false} offset={0.20} darkness={0.78} />
        </EffectComposer>
      </Canvas>
    </div>
  );
}
