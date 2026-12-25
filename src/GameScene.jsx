import React, { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { sfx } from './game/audio.js';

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

function BlackHole({ position = [6.8, 2.6, -30], radius = 3.6 }) {
  const quadRef = useRef();
  const matRef = useRef();
  const timeRef = useRef(0);
  const emberColor = useMemo(() => new THREE.Color(), []);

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
    () => BH_FRAGMENT.replace('OCTAVES', lowQuality ? '2' : '4'),
    [lowQuality],
  );

  // Sparse embers for parallax depth; colour updated per-frame for Doppler.
  const COUNT = lowQuality ? 320 : 800;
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
      pos.set([x, y, z], i * 3);
      // Doppler: approaching (left) white-gold bright, receding deep orange dim.
      const doppler = 0.5 - cos * 0.5;
      const heat = Math.max(0, 1 - (p.rr / radius - 1.5) / 2.2);
      emberColor.setHSL(0.075 + heat * 0.045 + doppler * 0.02, 0.98 - doppler * 0.25, 0.30 + heat * 0.30 + doppler * 0.28);
      col.set([emberColor.r, emberColor.g, emberColor.b], i * 3);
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
}

// ---------------------------------------------------------------------------
// Player ship — built from primitives: swept hull, canopy, twin cannons,
// wing pods, engine glow. Banks and pitches with movement.
// ---------------------------------------------------------------------------
function PlayerShip({ controlRef, playing, onFire }) {
  const ship = useRef();
  const glowL = useRef();
  const glowR = useRef();
  const lastShot = useRef(0);
  const barrel = useRef(1);
  const prev = useRef({ x: 0, y: 0 });

  useFrame((state, dt) => {
    if (!ship.current) return;
    const step = Math.min(dt, 0.05);
    const c = controlRef.current;
    const useHand = c.handActive;
    // WASD / arrows integrate a virtual stick; any key press takes over
    // from the mouse until the player moves the mouse again.
    const kx = (c.keys.has('KeyD') || c.keys.has('ArrowRight') ? 1 : 0) - (c.keys.has('KeyA') || c.keys.has('ArrowLeft') ? 1 : 0);
    const ky = (c.keys.has('KeyW') || c.keys.has('ArrowUp') ? 1 : 0) - (c.keys.has('KeyS') || c.keys.has('ArrowDown') ? 1 : 0);
    if (kx || ky) {
      c.keyX = THREE.MathUtils.clamp(c.keyX + kx * step * 2.4, -1, 1);
      c.keyY = THREE.MathUtils.clamp(c.keyY + ky * step * 2.4, -1, 1);
      c.mouseX = c.keyX; c.mouseY = c.keyY;
    }
    const ix = useHand ? c.handX : c.mouseX;
    const iy = useHand ? c.handY : c.mouseY;
    const firing = playing && (c.handFiring || c.mouseFiring || c.keyFiring);
    const tx = THREE.MathUtils.clamp(ix, -1, 1) * 3.1;
    const ty = THREE.MathUtils.clamp(iy, -1, 1) * 1.9 - 0.55;
    const k = 1 - Math.pow(0.0001, step); // frame-rate independent smoothing
    ship.current.position.x += (tx - ship.current.position.x) * k;
    ship.current.position.y += (ty - ship.current.position.y) * k;
    ship.current.position.z = 2.9 + Math.sin(state.clock.elapsedTime * 1.6) * 0.045;

    const vx = (ship.current.position.x - prev.current.x) / Math.max(step, 0.001);
    const vy = (ship.current.position.y - prev.current.y) / Math.max(step, 0.001);
    prev.current = { x: ship.current.position.x, y: ship.current.position.y };
    ship.current.rotation.z = THREE.MathUtils.lerp(ship.current.rotation.z, THREE.MathUtils.clamp(-vx * 0.16, -0.65, 0.65), 0.12);
    ship.current.rotation.x = THREE.MathUtils.lerp(ship.current.rotation.x, THREE.MathUtils.clamp(vy * 0.07, -0.35, 0.35), 0.12);
    ship.current.rotation.y = THREE.MathUtils.lerp(ship.current.rotation.y, THREE.MathUtils.clamp(-vx * 0.05, -0.3, 0.3), 0.12);

    const flicker = 2.6 + Math.sin(state.clock.elapsedTime * 42) * 0.7 + (firing ? 1.6 : 0);
    if (glowL.current) glowL.current.material.emissiveIntensity = flicker;
    if (glowR.current) glowR.current.material.emissiveIntensity = flicker;

    if (firing && state.clock.elapsedTime - lastShot.current > 0.13) {
      lastShot.current = state.clock.elapsedTime;
      barrel.current *= -1;
      onFire([
        ship.current.position.x + barrel.current * 0.52,
        ship.current.position.y + 0.02,
        ship.current.position.z - 0.9,
      ]);
      sfx.shoot();
    }
  });

  const hull = <meshStandardMaterial color="#1b2436" metalness={0.85} roughness={0.32} />;
  const dark = <meshStandardMaterial color="#0b0f1a" metalness={0.7} roughness={0.45} />;
  const trim = <meshStandardMaterial color="#c9a86a" metalness={0.95} roughness={0.25} />;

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
          {/* engine glow */}
          <mesh ref={s < 0 ? glowL : glowR} position={[s * 0.52, -0.05, 0.78]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.085, 0.045, 0.30, 12]} />
            <meshStandardMaterial color="#7dd3fc" emissive="#38bdf8" emissiveIntensity={3} toneMapped={false} transparent opacity={0.92} />
          </mesh>
        </group>
      ))}
      {/* tail fin */}
      <mesh position={[0, 0.24, 0.78]} rotation={[-0.35, 0, 0]}>
        <boxGeometry args={[0.035, 0.34, 0.42]} />
        {hull}
      </mesh>
      <pointLight color="#67e8f9" intensity={3.2} distance={5} position={[0, 0.3, 0.6]} />
    </group>
  );
}

// ---------------------------------------------------------------------------
// Enemies — three classes. State lives in refs; meshes are pooled by React
// keys but positions update imperatively at frame rate.
// ---------------------------------------------------------------------------
const ENEMY_TYPES = {
  drone: { hp: 1, speed: 3.4, radius: 0.55, score: 100, color: '#fdba74', emissive: '#ea580c' },
  dart: { hp: 1, speed: 5.6, radius: 0.42, score: 150, color: '#f9a8d4', emissive: '#db2777' },
  tank: { hp: 4, speed: 1.9, radius: 0.95, score: 300, color: '#fca5a5', emissive: '#b91c1c' },
};

function Enemy({ data }) {
  const ref = useRef();
  data.ref = ref;
  const t = ENEMY_TYPES[data.type];
  useFrame((state, dt) => {
    if (!ref.current || data.dead) return;
    const step = Math.min(dt, 0.05);
    data.pos.z += t.speed * data.speedMul * step;
    if (data.type === 'dart') data.pos.x += Math.sin(state.clock.elapsedTime * 3.2 + data.phase) * step * 1.5;
    ref.current.position.set(data.pos.x, data.pos.y, data.pos.z);
    ref.current.rotation.y += dt * (data.type === 'tank' ? 0.5 : 1.6);
    ref.current.rotation.x += dt * 0.6;
    const flash = data.flash > 0 ? 1 : 0;
    if (data.flash > 0) data.flash -= dt;
    ref.current.scale.setScalar(1 + flash * 0.18);
  });
  return (
    <group ref={ref} position={[data.pos.x, data.pos.y, data.pos.z]}>
      <mesh>
        {data.type === 'tank'
          ? <icosahedronGeometry args={[0.62, 0]} />
          : data.type === 'dart'
            ? <coneGeometry args={[0.34, 1.0, 5]} />
            : <octahedronGeometry args={[0.42]} />}
        <meshStandardMaterial color={t.color} emissive={t.emissive} emissiveIntensity={1.9} metalness={0.5} roughness={0.3} toneMapped={false} />
      </mesh>
      <mesh rotation={[Math.PI / 3, 0, 0]}>
        <torusGeometry args={[t.radius, 0.035, 8, 36]} />
        <meshStandardMaterial color="#f43f5e" emissive="#f43f5e" emissiveIntensity={2.6} toneMapped={false} />
      </mesh>
      {data.type === 'tank' && (
        <mesh rotation={[-Math.PI / 3, 0, 0]}>
          <torusGeometry args={[t.radius * 1.18, 0.03, 8, 36]} />
          <meshStandardMaterial color="#fbbf24" emissive="#d97706" emissiveIntensity={2.2} toneMapped={false} />
        </mesh>
      )}
    </group>
  );
}

function Laser({ data }) {
  const ref = useRef();
  data.ref = ref;
  useFrame((_, dt) => {
    if (!ref.current || data.dead) return;
    data.pos.z -= 34 * Math.min(dt, 0.05);
    ref.current.position.set(data.pos.x, data.pos.y, data.pos.z);
  });
  return (
    <mesh ref={ref} position={[data.pos.x, data.pos.y, data.pos.z]} rotation={[Math.PI / 2, 0, 0]}>
      <cylinderGeometry args={[0.022, 0.022, 1.35, 6]} />
      <meshBasicMaterial color="#ff4d7e" toneMapped={false} />
    </mesh>
  );
}

function Explosion({ data }) {
  const ref = useRef();
  const geo = useMemo(() => {
    const pos = new Float32Array(42 * 3);
    const vel = [];
    for (let i = 0; i < 42; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(1.6 + Math.random() * 3.4);
      vel.push(v);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.userData = { vel };
    return g;
  }, []);
  useFrame((_, dt) => {
    if (!ref.current) return;
    data.age += dt;
    const pos = geo.attributes.position.array;
    geo.userData.vel.forEach((v, i) => {
      pos[i * 3] = v.x * data.age;
      pos[i * 3 + 1] = v.y * data.age;
      pos[i * 3 + 2] = v.z * data.age;
    });
    geo.attributes.position.needsUpdate = true;
    ref.current.material.opacity = Math.max(0, 0.95 - data.age * 1.7);
  });
  return (
    <points ref={ref} geometry={geo} position={data.pos}>
      <pointsMaterial size={0.11} color={data.color} transparent opacity={0.95} depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

// ---------------------------------------------------------------------------
// World simulation: spawning, real collision, breaches. Runs inside Canvas.
// ---------------------------------------------------------------------------
function World({ playing, level, onKill, onBreach, onHit, entities, setEntities }) {
  const spawnTimer = useRef(0);
  const idRef = useRef(1);

  useFrame((_, dt) => {
    const step = Math.min(dt, 0.05);
    const { lasers, enemies, explosions } = entities.current;
    let changed = false;

    if (playing) {
      spawnTimer.current -= step;
      const interval = Math.max(0.42, 1.15 - level * 0.09);
      if (spawnTimer.current <= 0) {
        spawnTimer.current = interval * (0.7 + Math.random() * 0.6);
        const roll = Math.random();
        const type = level >= 3 && roll > 0.86 ? 'tank' : level >= 2 && roll > 0.62 ? 'dart' : 'drone';
        enemies.push({
          id: idRef.current++, type, hp: ENEMY_TYPES[type].hp, dead: false, flash: 0,
          phase: Math.random() * Math.PI * 2,
          speedMul: 1 + (level - 1) * 0.12,
          pos: { x: (Math.random() - 0.5) * 6.4, y: (Math.random() - 0.5) * 3.4 + 0.3, z: -26 },
        });
        changed = true;
      }
    }

    // Collision: real 3D distance between laser head and enemy centre.
    for (const laser of lasers) {
      if (laser.dead) continue;
      if (laser.pos.z < -30) { laser.dead = true; changed = true; continue; }
      for (const enemy of enemies) {
        if (enemy.dead) continue;
        const r = ENEMY_TYPES[enemy.type].radius + 0.16;
        const dx = laser.pos.x - enemy.pos.x;
        const dy = laser.pos.y - enemy.pos.y;
        const dz = laser.pos.z - enemy.pos.z;
        if (dx * dx + dy * dy < r * r && Math.abs(dz) < 1.1) {
          laser.dead = true;
          if (onHit) onHit();
          enemy.hp -= 1;
          enemy.flash = 0.12;
          changed = true;
          if (enemy.hp <= 0) {
            enemy.dead = true;
            explosions.push({
              id: idRef.current++, age: 0,
              pos: [enemy.pos.x, enemy.pos.y, enemy.pos.z],
              color: ENEMY_TYPES[enemy.type].emissive,
            });
            onKill(ENEMY_TYPES[enemy.type].score);
            sfx.hit();
          }
          break;
        }
      }
    }

    for (const enemy of enemies) {
      if (!enemy.dead && enemy.pos.z > 4.2) {
        enemy.dead = true;
        changed = true;
        if (playing) { onBreach(); sfx.breach(); }
      }
    }
    for (const ex of explosions) {
      if (ex.age > 0.65 && !ex.dead) { ex.dead = true; changed = true; }
    }

    if (changed) {
      entities.current = {
        lasers: lasers.filter((l) => !l.dead),
        enemies: enemies.filter((e) => !e.dead),
        explosions: explosions.filter((e) => !e.dead),
      };
      setEntities({ ...entities.current });
    }
  });
  return null;
}

export default function GameScene({ controlRef, playing, level, onKill, onBreach, onShoot, onHit, frozen, entities, setEntities, resetKey }) {
  const fire = (pos) => {
    if (onShoot) onShoot();
    entities.current.lasers.push({ id: Date.now() + Math.random(), dead: false, pos: { x: pos[0], y: pos[1], z: pos[2] } });
    setEntities({ ...entities.current });
  };

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 10 }}>
      <Canvas key={resetKey} frameloop={frozen ? 'never' : 'always'} camera={{ position: [0, 0, 5], fov: 65 }} gl={{ antialias: true, powerPreference: 'high-performance' }} dpr={[1, 1.75]}>
        <color attach="background" args={['#04060c']} />
        <fog attach="fog" args={['#04060c', 18, 46]} />
        <ambientLight intensity={0.35} />
        <directionalLight position={[6, 8, 6]} intensity={1.6} color="#fff2dd" />
        <pointLight position={[-8, -4, 2]} color="#2b4a7a" intensity={40} distance={40} decay={1.8} />
        <Stars radius={130} depth={50} count={3800} factor={5} saturation={0.55} fade speed={1.4} />
        <BlackHole />
        <World playing={playing} onHit={onHit} level={level} onKill={onKill} onBreach={onBreach} entities={entities} setEntities={setEntities} />
        {entities.current.lasers.map((l) => <Laser key={l.id} data={l} />)}
        {entities.current.enemies.map((e) => <Enemy key={e.id} data={e} />)}
        {entities.current.explosions.map((e) => <Explosion key={e.id} data={e} />)}
        <PlayerShip controlRef={controlRef} playing={playing} onFire={fire} />
        <EffectComposer>
          <Bloom intensity={1.25} luminanceThreshold={0.18} luminanceSmoothing={0.85} mipmapBlur />
          <Vignette eskil={false} offset={0.22} darkness={0.72} />
        </EffectComposer>
      </Canvas>
    </div>
  );
}
