import React, { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { sfx } from './game/audio.js';

// ---------------------------------------------------------------------------
// Gargantua — a black hole backdrop: event horizon, photon ring, a particle
// accretion disk with Kepler motion, and the lensed arc of the far side of
// the disk bending over the top (the Interstellar signature).
// ---------------------------------------------------------------------------
function BlackHole({ position = [6.8, 2.6, -30], radius = 3.6 }) {
  const diskRef = useRef();
  const arcRef = useRef();
  const COUNT = 2600;

  const { diskGeo, arcGeo } = useMemo(() => {
    const make = (lensed) => {
      const pos = new Float32Array(COUNT * 3);
      const col = new Float32Array(COUNT * 3);
      const meta = [];
      const c = new THREE.Color();
      for (let i = 0; i < COUNT; i++) {
        const rr = radius * (1.45 + Math.pow(Math.random(), 1.9) * 2.1);
        const a = Math.random() * Math.PI * 2;
        meta.push({ rr, a, sp: 0.5 / Math.pow(rr / radius, 1.5) });
        const heat = Math.max(0, 1 - (rr / radius - 1.55) / 2.6);
        c.setHSL(0.085 + heat * 0.04, 0.98, 0.48 + heat * 0.40);
        col.set([c.r, c.g, c.b], i * 3);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.userData = { meta, lensed };
      return geo;
    };
    return { diskGeo: make(false), arcGeo: make(true) };
  }, [radius]);

  const update = (geo, dt) => {
    const pos = geo.attributes.position.array;
    const { meta, lensed } = geo.userData;
    for (let i = 0; i < meta.length; i++) {
      const p = meta[i];
      p.a += p.sp * dt;
      const sin = Math.sin(p.a);
      const cos = Math.cos(p.a);
      if (lensed && sin > 0) { pos.set([0, -999, 0], i * 3); continue; } // far side only
      const lens = lensed
        ? Math.exp(-Math.pow(p.rr / radius - 1.65, 2)) * radius * 1.35 * Math.pow(Math.abs(cos), 0.4)
        : 0;
      pos[i * 3] = cos * p.rr;
      pos[i * 3 + 1] = sin * p.rr * 0.16 + lens;
      pos[i * 3 + 2] = sin * p.rr * 0.30;
    }
    geo.attributes.position.needsUpdate = true;
  };

  useFrame((_, dt) => {
    const step = Math.min(dt, 0.05);
    update(diskGeo, step);
    update(arcGeo, step);
  });

  return (
    <group position={position}>
      {/* ambient glow */}
      <mesh>
        <sphereGeometry args={[radius * 2.5, 32, 32]} />
        <meshBasicMaterial color="#ff9a3c" transparent opacity={0.045} depthWrite={false} />
      </mesh>
      {/* accretion disk + lensed arc */}
      <points ref={diskRef} geometry={diskGeo}>
        <pointsMaterial size={0.07} vertexColors transparent opacity={0.95} depthWrite={false} blending={THREE.AdditiveBlending} sizeAttenuation />
      </points>
      <points ref={arcRef} geometry={arcGeo}>
        <pointsMaterial size={0.075} vertexColors transparent opacity={0.9} depthWrite={false} blending={THREE.AdditiveBlending} sizeAttenuation />
      </points>
      {/* bright inner disk edge — the hot rim just outside the horizon */}
      <mesh rotation={[Math.PI / 2.18, 0, 0]} scale={[1, 1, 1]}>
        <ringGeometry args={[radius * 1.42, radius * 1.95, 128]} />
        <meshBasicMaterial color="#ffd9a0" transparent opacity={0.30} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh rotation={[Math.PI / 2.18, 0, 0]}>
        <ringGeometry args={[radius * 1.95, radius * 2.9, 128]} />
        <meshBasicMaterial color="#ff9a3c" transparent opacity={0.10} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
      {/* event horizon */}
      <mesh>
        <sphereGeometry args={[radius, 48, 48]} />
        <meshBasicMaterial color="#000000" />
      </mesh>
      {/* photon ring */}
      <mesh>
        <torusGeometry args={[radius * 1.10, radius * 0.035, 16, 160]} />
        <meshBasicMaterial color="#ffe9c4" toneMapped={false} />
      </mesh>
      <mesh>
        <torusGeometry args={[radius * 1.17, radius * 0.09, 16, 160]} />
        <meshBasicMaterial color="#ff9a3c" transparent opacity={0.28} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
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
  drone: { hp: 1, speed: 3.4, radius: 0.55, score: 100, color: '#a78bfa', emissive: '#7c3aed' },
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
function World({ controlRef, playing, level, onKill, onBreach, entities, setEntities }) {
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

export default function GameScene({ controlRef, playing, level, onKill, onBreach, entities, setEntities, resetKey }) {
  const fire = (pos) => {
    entities.current.lasers.push({ id: Date.now() + Math.random(), dead: false, pos: { x: pos[0], y: pos[1], z: pos[2] } });
    setEntities({ ...entities.current });
  };

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 10 }}>
      <Canvas key={resetKey} camera={{ position: [0, 0, 5], fov: 65 }} gl={{ antialias: true }} dpr={[1, 1.75]}>
        <color attach="background" args={['#04060c']} />
        <fog attach="fog" args={['#04060c', 18, 46]} />
        <ambientLight intensity={0.35} />
        <directionalLight position={[6, 8, 6]} intensity={1.6} color="#fff2dd" />
        <pointLight position={[-8, -4, 2]} color="#2b4a7a" intensity={40} distance={40} decay={1.8} />
        <Stars radius={130} depth={50} count={3800} factor={5} saturation={0.55} fade speed={1.4} />
        <BlackHole />
        <World controlRef={controlRef} playing={playing} level={level} onKill={onKill} onBreach={onBreach} entities={entities} setEntities={setEntities} />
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
