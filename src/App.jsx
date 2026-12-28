import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Hand, MousePointer2, Pause, Play, RotateCcw, Shield, Volume2, VolumeX, Zap, Sparkles } from 'lucide-react';
import { useHandTracking } from './hooks/useHandTracking';
const GameScene = lazy(() => import('./GameScene')); // shell + menu paint before three.js arrives
import { setMuted, isMuted, unlockAudio, disposeAudio, sfx } from './game/audio.js';
import { nextUnlock, isMilestoneKill, isGrazeVent, hitmarkerScale } from './game/sim.js';
// Guarded storage (team-backend): private mode / corrupt values never crash boot.
const readNum=(k)=>{try{const v=Number(localStorage.getItem(k));return Number.isFinite(v)&&v>0?v:0;}catch{return 0;}};
const writeNum=(k,v)=>{try{localStorage.setItem(k,String(v));}catch{}};
import './App.css';

const KILLS_PER_LEVEL = 10;
const START_LIVES = 3;

export default function App() {
  const controlRef = useRef({
    handX: 0, handY: 0, handActive: false, handFiring: false,
    mouseX: 0, mouseY: 0, mouseFiring: false, keyFiring: false,
    keyX: 0, keyY: 0, keys: new Set(),
    // Touch: left-thumb virtual joystick steers, right-thumb touch aims
    // and fires. dashQueued is consumed by the ship's fixed-step loop.
    joyActive: false, joyX: 0, joyY: 0,
    touchAimActive: false, touchAimX: 0, touchAimY: 0, touchFiring: false,
    dashQueued: false,
  });
  const { videoRef, status, detected } = useHandTracking(controlRef);

  const [phase, setPhase] = useState('menu'); // menu | playing | paused | gameover
  const [score, setScore] = useState(0);
  const [kills, setKills] = useState(0);
  const [lives, setLives] = useState(START_LIVES);
  const [combo, setCombo] = useState(1);
  const [mutedUi, setMutedUi] = useState(() => isMuted()); // persisted in localStorage
  // Cinematic quality tier: cinematic (shadows/CA/full field) | balanced | low.
  const [quality, setQuality] = useState(() => {
    try {
      const q = localStorage.getItem('space-blaster-quality');
      if (q === 'cinematic' || q === 'balanced' || q === 'low') return q;
    } catch { /* private mode */ }
    return window.matchMedia('(pointer: coarse)').matches ? 'balanced' : 'cinematic';
  });
  const cycleQuality = () => setQuality((q) => {
    const next = q === 'cinematic' ? 'balanced' : q === 'balanced' ? 'low' : 'cinematic';
    try { localStorage.setItem('space-blaster-quality', next); } catch { /* ignore */ }
    return next;
  });
  const [resetKey, setResetKey] = useState(0);
  const [highScore, setHighScore] = useState(() => readNum('space-blaster-high'));
  const [bestWave, setBestWave] = useState(() => readNum('space-blaster-best-wave'));
  const comboTimer = useRef(null);
  const crosshairRef = useRef(null);
  const statsRef = useRef({ shots: 0, hits: 0, bestCombo: 1, grazes: 0 });
  // Refs mirror combo/kills so scene callbacks (kill/graze/breach) read
  // exact current values without side effects inside state updaters.
  const comboRef = useRef(1);
  const killsRef = useRef(0);
  const [comboKey, setComboKey] = useState(0);
  const [flashKey, setFlashKey] = useState(0);
  const [banner, setBanner] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [finalStats, setFinalStats] = useState(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  // Shared telemetry written by the scene at frame rate, read by HUD bars
  // in the RAF below — no React re-render per frame.
  const hudRef = useRef({ heat: 0, overheated: false, dash: 1, dashing: false, speed: 1, shield: 1, hitAt: 0, grazeAt: 0 });
  const fxRef = useRef({ speed: 0.32, dashing: false, shake: 0, hitStopUntil: 0 });
  const shieldRef = useRef({ charge: 1, rechargeAt: 0 });
  const heatBarRef = useRef(null);
  const dashBarRef = useRef(null);
  const shieldBarRef = useRef(null);
  const speedRef = useRef(null);
  const joyBaseRef = useRef(null);
  const joyNubRef = useRef(null);
  const [shieldReadyUi, setShieldReadyUi] = useState(true);

  const level = Math.floor(kills / KILLS_PER_LEVEL) + 1;
  const levelProgress = (kills % KILLS_PER_LEVEL) / KILLS_PER_LEVEL;

  const start = useCallback(() => {
    setScore(0); setKills(0); setLives(START_LIVES); setCombo(1);
    comboRef.current = 1; killsRef.current = 0;
    statsRef.current = { shots: 0, hits: 0, bestCombo: 1, grazes: 0 };
    setBanner(null); setFinalStats(null); setAnnounce('Launch. Hostiles inbound.');
    shieldRef.current = { charge: 1, rechargeAt: 0 };
    hudRef.current.shield = 1;
    setShieldReadyUi(true);
    fxRef.current.shake = 0;
    setResetKey((k) => k + 1);
    setPhase('playing');
    unlockAudio();
    sfx.start();
  }, []);

  const onKill = useCallback((points, kind) => {
    const c = comboRef.current;
    // Kill sound lives here: App owns the combo, so pitch escalates with
    // the streak (tank kills land deeper via power).
    sfx.hit(c, kind === 'tank' ? 1.7 : 1);
    setScore((s) => s + points * c);
    const nextCombo = Math.min(8, c + 1);
    comboRef.current = nextCombo;
    setCombo(nextCombo);
    statsRef.current.bestCombo = Math.max(statsRef.current.bestCombo, nextCombo);
    setComboKey((k) => k + 1);
    const nextKills = killsRef.current + 1;
    killsRef.current = nextKills;
    setKills(nextKills);
    if (isMilestoneKill(nextKills) && shieldRef.current.charge < 1) { shieldRef.current={charge:1,rechargeAt:0}; hudRef.current.shield=1; setShieldReadyUi(true); setAnnounce('Milestone: shield recharged.'); sfx.shield(); }
    if (nextKills % KILLS_PER_LEVEL === 0) {
      sfx.levelUp();
      const lvl = nextKills / KILLS_PER_LEVEL + 1;
      const sub = lvl === 2 ? 'DART ROCKS INBOUND'
        : lvl === 3 ? 'TANK ROCKS INBOUND — 4 HP'
        : 'HOSTILES FASTER · DENSER STREAM';
      setBanner({ level: lvl, sub, key: nextKills });
      setAnnounce(`Wave ${lvl}. ${sub.toLowerCase()}.`);
      setTimeout(() => setBanner(null), 1800);
    }
    clearTimeout(comboTimer.current);
    comboTimer.current = setTimeout(() => { comboRef.current = 1; setCombo(1); }, 3500);
  }, []);

  // Graze bonus: flat points, no combo change — tight aim pays a little
  // even when the rock survives. Counted for the game-over stats.
  const onGraze = useCallback((points) => {
    statsRef.current.grazes += 1;
    setScore((s) => s + points);
    if (isGrazeVent(statsRef.current.grazes) && shieldRef.current.charge < 1) { shieldRef.current={charge:1,rechargeAt:0}; hudRef.current.shield=1; setShieldReadyUi(true); setAnnounce('Graze vent: shield recharged.'); sfx.shield(); }
  }, []);

  const onBreach = useCallback(() => {
    // Charged shield absorbs the breach instead of hull, then recharges
    // over 12 s (bar in HUD). Fairness: one free mistake per recharge.
    if (shieldRef.current.charge >= 1) {
      shieldRef.current.charge = 0;
      shieldRef.current.rechargeAt = performance.now() + 12000;
      hudRef.current.shield = 0;
      setShieldReadyUi(false);
      comboRef.current = 1; setCombo(1);
      setFlashKey((k) => k + 1);
      setAnnounce('Shield absorbed the breach. Recharging.');
      sfx.shield();
      return;
    }
    comboRef.current = 1; setCombo(1);
    setFlashKey((k) => k + 1);
    setLives((l) => {
      const next = l - 1;
      setAnnounce(next <= 0 ? 'Station overrun. Game over.' : `Hull breach. ${next} hull remaining.`);
      if (next <= 0) {
        const st = statsRef.current;
        const waveReached = Math.floor(killsRef.current / KILLS_PER_LEVEL) + 1;
        const prevBestWave = readNum('space-blaster-best-wave');
        if (waveReached > prevBestWave) {
          writeNum('space-blaster-best-wave', waveReached);
          setBestWave(waveReached);
        }
        setFinalStats({
          ...st,
          accuracy: st.shots ? Math.round((st.hits / st.shots) * 100) : 0,
          wave: waveReached,
          newBestWave: waveReached > prevBestWave && prevBestWave > 0,
        });
        setPhase('gameover');
        sfx.gameOver();
        setScore((s) => {
          if (s > readNum('space-blaster-high')) {
            writeNum('space-blaster-high', s);
            setHighScore(s);
          }
          return s;
        });
      }
      return Math.max(0, next);
    });
  }, []);

  // Mouse / touch fallback + keyboard
  useEffect(() => {
    const ndc = (e) => [
      (e.clientX / window.innerWidth) * 2 - 1,
      -((e.clientY / window.innerHeight) * 2 - 1),
    ];
    // Touch zones by pointerId: left 45% = joystick, right = aim + fire.
    const touches = new Map();
    const move = (e) => {
      const c = controlRef.current;
      if (e.pointerType === 'touch') {
        const t = touches.get(e.pointerId);
        if (!t) return;
        if (t.zone === 'joy') {
          const dx = (e.clientX - t.x0) / 56;
          const dy = (e.clientY - t.y0) / 56;
          const len = Math.hypot(dx, dy);
          const cl = len > 1 ? 1 / len : 1;
          c.joyX = dx * cl;
          c.joyY = -dy * cl;
          if (joyNubRef.current) {
            joyNubRef.current.style.transform =
              `translate(calc(-50% + ${c.joyX * 34}px), calc(-50% + ${-c.joyY * 34}px))`;
          }
        } else {
          [c.touchAimX, c.touchAimY] = ndc(e);
        }
        return;
      }
      [c.mouseX, c.mouseY] = ndc(e);
    };
    const down = (e) => {
      unlockAudio(); // first gesture unlocks WebAudio
      const c = controlRef.current;
      if (e.pointerType === 'touch') {
        if (phaseRef.current !== 'playing' || e.target.closest('button')) return;
        if (e.clientX < window.innerWidth * 0.45 && !c.joyActive) {
          touches.set(e.pointerId, { zone: 'joy', x0: e.clientX, y0: e.clientY });
          c.joyActive = true; c.joyX = 0; c.joyY = 0;
          if (joyBaseRef.current) {
            joyBaseRef.current.style.opacity = '1';
            joyBaseRef.current.style.left = `${e.clientX}px`;
            joyBaseRef.current.style.top = `${e.clientY}px`;
          }
        } else {
          touches.set(e.pointerId, { zone: 'aim' });
          c.touchAimActive = true;
          c.touchFiring = true;
          [c.touchAimX, c.touchAimY] = ndc(e);
        }
        return;
      }
      // Only gameplay clicks fire. Clicks on Resume/Launch/pause buttons must
      // not latch mouseFiring (that left firing state stuck across pause).
      if (e.button === 0 && phaseRef.current === 'playing' && !e.target.closest('button')) {
        c.mouseFiring = true;
        [c.mouseX, c.mouseY] = ndc(e);
      }
    };
    const up = (e) => {
      const c = controlRef.current;
      c.mouseFiring = false;
      if (e && e.pointerType === 'touch') {
        const t = touches.get(e.pointerId);
        touches.delete(e.pointerId);
        if (t?.zone === 'joy') {
          c.joyActive = false; c.joyX = 0; c.joyY = 0;
          if (joyBaseRef.current) joyBaseRef.current.style.opacity = '0';
          if (joyNubRef.current) joyNubRef.current.style.transform = 'translate(-50%,-50%)';
        } else if (t?.zone === 'aim') {
          c.touchAimActive = false;
          c.touchFiring = false;
        }
      }
    };
    const clearFiring = () => {
      const c = controlRef.current;
      c.mouseFiring = false;
      c.keyFiring = false;
      c.handFiring = false;
      c.touchFiring = false;
      c.touchAimActive = false;
      c.joyActive = false;
      c.dashQueued = false;
      touches.clear();
      if (joyBaseRef.current) joyBaseRef.current.style.opacity = '0';
    };
    const STEER = ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','KeyA','KeyD','KeyW','KeyS'];
    const key = (downEvent) => (e) => {
      if (STEER.includes(e.code)) {
        if (downEvent) controlRef.current.keys.add(e.code); else controlRef.current.keys.delete(e.code);
        e.preventDefault();
      }
      if (e.code === 'Space') { controlRef.current.keyFiring = downEvent; e.preventDefault(); }
      if (downEvent && (e.code === 'KeyP' || e.code === 'Escape')) {
        if (phaseRef.current === 'playing') setPhase('paused');
        else if (phaseRef.current === 'paused') setPhase('playing');
      }
      if (downEvent && e.code === 'KeyM') toggleMute();
      if (downEvent && (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE')) {
        if (phaseRef.current === 'playing') controlRef.current.dashQueued = true;
      }
      if (downEvent && e.code === 'KeyR' && phaseRef.current !== 'menu') start(); // instant restart
      if (downEvent && e.code === 'Enter' && phaseRef.current !== 'playing') start();
    };
    const kd = (e) => { unlockAudio(); key(true)(e); };
    const ku = key(false);
    const autoPause = () => { clearFiring(); if (phaseRef.current === 'playing') { setPhase('paused'); setAnnounce('Paused.'); } };
    const onVis = () => { if (document.hidden) autoPause(); };
    const noMenu = (e) => e.preventDefault();
    window.addEventListener('blur', autoPause);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('contextmenu', noMenu);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => {
      window.removeEventListener('blur', autoPause);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('contextmenu', noMenu);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
    };
  }, [start]);

  // StringTune split-text reveal — menu title only, lazy-loaded, torn down on leave
  useEffect(() => {
    if (phase !== 'menu') return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    let tune = null;
    let cancelled = false;
    (async () => {
      const [{ default: StringTune }, { StringSplit }] = await Promise.all([
        import('@fiddle-digital/string-tune/core'),
        import('@fiddle-digital/string-tune/text'),
      ]);
      if (cancelled) return;
      tune = StringTune.getInstance();
      tune.use(StringSplit);
      tune.start(60);
    })().catch(() => { /* title stays plain if the effect fails to load */ });
    return () => { cancelled = true; if (tune) tune.destroy(); };
  }, [phase]);

  const toggleMute = () => {
    setMutedUi((m) => { setMuted(!m); return !m; });
  };

  // Entering/leaving play always starts from a clean trigger: no latched
  // mouse/space/pinch state can carry across pause, resume or restart.
  useEffect(() => {
    const c = controlRef.current;
    c.mouseFiring = false;
    c.keyFiring = false;
    c.handFiring = false;
    c.touchFiring = false;
    c.touchAimActive = false;
    c.joyActive = false;
    c.dashQueued = false;
    if (joyBaseRef.current) joyBaseRef.current.style.opacity = '0';
  }, [phase]);

  // Full-viewport fit: track the visual viewport (mobile URL bar,
  // orientation) into CSS vars so the app never scrolls or clips HUD.
  useEffect(() => {
    const vv = window.visualViewport;
    const apply = () => {
      const w = vv ? vv.width : window.innerWidth;
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--app-w', `${w}px`);
      document.documentElement.style.setProperty('--app-h', `${h}px`);
    };
    apply();
    vv?.addEventListener('resize', apply);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    return () => {
      vv?.removeEventListener('resize', apply);
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
    };
  }, []);

  // Audio teardown on unmount: no orphaned AudioContext.
  useEffect(() => () => disposeAudio(), []);

  const countShot = useCallback(() => { statsRef.current.shots += 1; }, []);
  const countHit = useCallback(() => { statsRef.current.hits += 1; }, []);
  const controlMode = detected ? 'hand' : 'mouse';
  const coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

  useEffect(() => {
    let raf;
    // Write-on-change cache (react-best-practices): the HUD RAF must not
    // touch style/textContent when the rounded value is unchanged —
    // unconditional writes every frame force style recalc over WebGL.
    const written = { heat: '', dash: '', hitScale: '', heatW: '', dashW: '', shieldW: '', speed: '', overheated: null, hit: null, graze: null };
    const tick = () => {
      const c = controlRef.current;
      const x = c.handActive ? c.handX : c.touchAimActive ? c.touchAimX : c.mouseX;
      const y = c.handActive ? c.handY : c.touchAimActive ? c.touchAimY : c.mouseY;
      if (crosshairRef.current) {
        const el = crosshairRef.current;
        el.style.transform =
          `translate(${(x * 0.5 + 0.5) * window.innerWidth}px, ${(-y * 0.5 + 0.5) * window.innerHeight}px) translate(-50%,-50%)`;
        if (written.overheated !== hudRef.current.overheated) {
          written.overheated = hudRef.current.overheated;
          el.classList.toggle('overheated', written.overheated);
        }
        // Reticle arc meters: heat (outer, gold->red) and dash charge
        // (inner, cyan) sweep around the crosshair via CSS vars — read
        // where the eyes already are, no glance at the HUD bars.
        const heat = hudRef.current.heat.toFixed(3);
        if (written.heat !== heat) { written.heat = heat; el.style.setProperty('--heat', heat); }
        const dash = hudRef.current.dash.toFixed(3);
        if (written.dash !== dash) { written.dash = dash; el.style.setProperty('--dash', dash); }
        const hitScale = hitmarkerScale(comboRef.current).toFixed(2);
        if (written.hitScale !== hitScale) { written.hitScale = hitScale; el.style.setProperty('--hit-scale', hitScale); }
        const now = performance.now();
        const hit = now - hudRef.current.hitAt < 140;
        if (written.hit !== hit) { written.hit = hit; el.classList.toggle('hit', hit); }
        const graze = now - hudRef.current.grazeAt < 220;
        if (written.graze !== graze) { written.graze = graze; el.classList.toggle('graze', graze); }
      }
      // Shield recharge (12 s) driven here so the bar stays honest.
      const sh = shieldRef.current;
      if (sh.charge < 1) {
        const remain = sh.rechargeAt - performance.now();
        sh.charge = Math.min(1, 1 - remain / 12000);
        hudRef.current.shield = sh.charge;
        if (sh.charge >= 1) setShieldReadyUi(true);
      }
      const hud = hudRef.current;
      if (heatBarRef.current) {
        const w = `${(hud.heat * 100).toFixed(1)}%`;
        if (written.heatW !== w) { written.heatW = w; heatBarRef.current.style.width = w; }
        heatBarRef.current.parentElement.classList.toggle('overheated', hud.overheated);
      }
      if (dashBarRef.current) {
        const w = `${(hud.dash * 100).toFixed(1)}%`;
        if (written.dashW !== w) { written.dashW = w; dashBarRef.current.style.width = w; }
      }
      if (shieldBarRef.current) {
        const w = `${(hud.shield * 100).toFixed(1)}%`;
        if (written.shieldW !== w) { written.shieldW = w; shieldBarRef.current.style.width = w; }
      }
      if (speedRef.current) {
        const label = hud.dashing ? 'BOOST' : `VEL ${(hud.speed * 38).toFixed(0)}`;
        if (written.speed !== label) { written.speed = label; speedRef.current.textContent = label; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className={`app ${phase === 'playing' ? 'playing' : ''}`}>
      <div className="sr-only" aria-live="polite">{announce}</div>
      {flashKey > 0 && <div key={flashKey} className="damage-flash" aria-hidden="true" />}
      {banner && phase === 'playing' && (
        <div key={banner.key} className="level-banner" aria-hidden="true">
          WAVE {banner.level}
          {banner.sub && <span className="banner-sub">{banner.sub}</span>}
        </div>
      )}
      <Suspense fallback={<div className="scene-loading" aria-busy="true">CALIBRATING SECTOR…</div>}>
      <GameScene
        controlRef={controlRef}
        playing={phase === 'playing'}
        level={level}
        levelProgress={levelProgress}
        onKill={onKill}
        onGraze={onGraze}
        onBreach={onBreach}
        resetKey={resetKey}
        frozen={phase === 'paused'}
        onShoot={countShot}
        onHit={countHit}
        hudRef={hudRef}
        fxRef={fxRef}
        quality={quality}
      />
      </Suspense>

      {/* HUD */}
      <div className="hud">
        <div className="hud-top">
          <div className="panel glass">
            <div className="brand">SPACE BLASTER</div>
            <div className="status-line">
              <span className={`dot ${detected ? 'on' : 'off'}`} />
              {status === 'active'
                ? detected ? 'NEURAL LOCK ACTIVE' : 'SHOW YOUR HAND — OR USE MOUSE'
                : status === 'loading' ? 'CALIBRATING CAMERA…'
                : 'CAMERA OFF — MOUSE CONTROL'}
            </div>
          </div>

          <div className="panel glass score-panel">
            <div className="label">SCORE</div>
            <div className="score">{score.toString().padStart(6, '0')}</div>
            <div className="sub" aria-live="polite">WAVE {level} · COMBO ×{combo} · BEST {highScore.toString().padStart(6, '0')}</div>
            {combo > 1 && <div className="combo-bar" aria-hidden="true"><i key={comboKey} /></div>}
            <div className="meter" role="progressbar" aria-label={`Progress to wave ${level + 1}`} aria-valuemin={0} aria-valuemax={KILLS_PER_LEVEL} aria-valuenow={kills % KILLS_PER_LEVEL}><i style={{ width: `${levelProgress * 100}%` }} /></div>
            <div className="telemetry-bars" aria-hidden="true">
              <span className="tbar heat"><em>HEAT</em><span className="track"><i ref={heatBarRef} /></span></span>
              <span className="tbar dash"><em>DASH</em><span className="track"><i ref={dashBarRef} /></span></span>
              <span className="vel" ref={speedRef}>VEL 38</span>
            </div>
          </div>

          <div className={`panel glass right ${lives === 1 && phase === 'playing' ? 'danger' : ''}`}>
            <div className="label">HULL INTEGRITY</div>
            <div className="lives">
              {Array.from({ length: START_LIVES }).map((_, i) => (
                <Shield key={i} size={20} className={i < lives ? 'life-on' : 'life-off'} />
              ))}
            </div>
            <div className="sub">{kills} KILLS</div>
            <div className="meter hull" role="progressbar" aria-label="Hull integrity" aria-valuemin={0} aria-valuemax={START_LIVES} aria-valuenow={lives}><i style={{ width: `${(lives / START_LIVES) * 100}%` }} /></div>
            <div className="label shield-label">SHIELD {shieldReadyUi ? 'READY' : 'RECHARGING'}</div>
            <div className="meter shield" aria-hidden="true"><i ref={shieldBarRef} style={{ width: '100%' }} /></div>
          </div>
        </div>

        <div className="hud-bottom">
          <div className="panel glass hint">
            {controlMode === 'hand'
              ? <><Hand size={14} /> Move hand to steer · pinch thumb + index to fire</>
              : coarse
                ? <><MousePointer2 size={14} /> Left thumb steers · right thumb aims + fires · BOOST to dash</>
                : <><MousePointer2 size={14} /> Mouse/WASD steer · click/SPACE fire · SHIFT dash</>}
            <span className="sep">·</span> P pause <span className="sep">·</span> R restart <span className="sep">·</span> M mute
          </div>
          <div className="hud-actions">
            {phase === 'playing' && (
              <button type="button" className="boost-btn glass" aria-label="Boost dash"
                onPointerDown={(e) => { e.preventDefault(); controlRef.current.dashQueued = true; }}>
                <Zap size={16} /> BOOST
              </button>
            )}
            {phase === 'playing' && (
              <button type="button" className="icon-btn glass" onClick={start} aria-label="Restart run"><RotateCcw size={16} /></button>
            )}
            {phase === 'playing' && (
              <button type="button" className="icon-btn glass" onClick={() => setPhase('paused')} aria-label="Pause"><Pause size={16} /></button>
            )}
            <button type="button" className="icon-btn glass" onClick={cycleQuality} aria-label={`Graphics quality: ${quality}. Tap to change`} title={`Quality: ${quality}`}>
              <Sparkles size={16} />
            </button>
            <button type="button" className="icon-btn glass" onClick={toggleMute} aria-label={mutedUi ? "Unmute" : "Mute"} aria-pressed={mutedUi}>
              {mutedUi ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
          </div>
        </div>
      </div>

      {/* Crosshair follows control mode */}
      {phase === 'playing' && (
        <div className="crosshair" ref={crosshairRef} aria-hidden="true">
          <span className="reticle-arc heat-arc" />
          <span className="reticle-arc dash-arc" />
          <Crosshair size={34} />
          <span className="hitmarker" />
        </div>
      )}

      {/* Overlays */}
      {phase !== 'playing' && (
        <div className={`overlay overlay-${phase}`}>
          <div className={`card glass card-${phase}`} role="dialog" aria-modal="true" aria-labelledby="card-title">
            {phase === 'menu' && (
              <>
                <h1 id="card-title" className="menu-title" string="split" string-split="line[center]|char-line[start]">Space <em>Blaster</em></h1>
                <p>You're flying the accretion disk at full burn. Asteroids stream toward the station — steer with your hand and pinch to fire, or mouse/WASD, SHIFT to dash through gaps. Shield absorbs one breach. Don't let them through.</p>
                <div className="legend">
                  <span><i className="sw drone" /> Drone rock · 100</span>
                  <span><i className="sw dart" /> Dart rock · 150 · from L2</span>
                  <span><i className="sw tank" /> Tank rock · 300 · 4 HP · from L3</span>
                  <span>Graze a rock · +15</span>
                </div>
                <div className="telemetry" aria-hidden="true"><span>SECTOR 07</span><span>ORBIT STABLE</span><span>THREAT RISING</span></div>
                <div className="menu-status">
                  <span className={`dot ${detected ? 'on' : 'off'}`} />
                  {status === 'active' ? (detected ? 'Hand tracked — pinch to fire' : 'Camera on — show your hand, or use mouse / WASD')
                    : status === 'loading' ? 'Calibrating camera… mouse works meanwhile'
                    : 'Camera off — mouse, touch or WASD control'}
                </div>
                <button type="button" className="btn" onClick={start} autoFocus><Play size={16} /> Launch</button>
                <button type="button" className="btn ghost" onClick={toggleMute} aria-pressed={mutedUi}>
                  {mutedUi ? <VolumeX size={15} /> : <Volume2 size={15} />} {mutedUi ? 'Unmute' : 'Mute'}
                </button>
                <button type="button" className="btn ghost" onClick={cycleQuality} aria-label={`Graphics quality: ${quality}. Tap to change`}>
                  <Sparkles size={15} /> {quality === 'cinematic' ? 'Cinematic' : quality === 'balanced' ? 'Balanced' : 'Low'} graphics
                </button>
                <div className="keys"><span><kbd>Enter</kbd> launch</span><span><kbd>WASD</kbd> steer</span><span><kbd>Space</kbd> fire</span><span><kbd>Shift</kbd> dash</span><span><kbd>P</kbd> pause</span><span><kbd>R</kbd> restart</span><span><kbd>M</kbd> mute</span></div>
                {(highScore > 0 || bestWave > 0) && (
                  <div className="best">
                    BEST {highScore.toString().padStart(6, '0')}
                    {bestWave > 0 && <> · BEST WAVE {bestWave}</>}
                  </div>
                )}
              </>
            )}
            {phase === 'paused' && (
              <>
                <h1 id="card-title">Paused</h1>
                <p>Score {score.toLocaleString()} · Wave {level} · {lives} hull remaining.</p>
                <button type="button" className="btn" onClick={() => setPhase('playing')} autoFocus><Play size={16} /> Resume</button>
                <button type="button" className="btn ghost" onClick={start}><RotateCcw size={15} /> Restart</button>
              </>
            )}
            {phase === 'gameover' && (
              <>
                <h1 id="card-title">Game <em>Over</em></h1>
                <p>Final score <strong>{score.toLocaleString()}</strong> · {kills} kills · reached wave {level}.</p>
                {finalStats && (
                  <div className="final-stats">
                    <span>ACCURACY<strong>{finalStats.accuracy}%</strong></span>
                    <span>SHOTS<strong>{finalStats.shots}</strong></span>
                    <span>BEST COMBO<strong>×{finalStats.bestCombo}</strong></span>
                    <span>GRAZES<strong>{finalStats.grazes}</strong></span>
                  </div>
                )}
                {score >= highScore && score > 0 && <div className="best gold">NEW BEST SCORE</div>}
                {finalStats?.newBestWave && <div className="best gold">NEW BEST WAVE {finalStats.wave}</div>}
                {bestWave > 0 && !finalStats?.newBestWave && (
                  <div className="best">BEST WAVE {bestWave}</div>
                )}
                {(() => {
                  const unlock = nextUnlock(level, kills, KILLS_PER_LEVEL);
                  return (
                    <div className="next-unlock">
                      NEXT: {unlock.label.toUpperCase()} AT WAVE {unlock.wave}
                      {' '}· {unlock.killsAway} MORE KILL{unlock.killsAway === 1 ? '' : 'S'} THAN THIS RUN
                    </div>
                  );
                })()}
                <button type="button" className="btn" onClick={start} autoFocus><RotateCcw size={16} /> Fly Again</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Virtual joystick (touch): base follows the left thumb */}
      <div className="joy-base" ref={joyBaseRef} aria-hidden="true">
        <div className="joy-nub" ref={joyNubRef} />
      </div>

      {/* Webcam mirror */}
      <div className="cam glass">
        <video ref={videoRef} muted playsInline />
        <span>CAM FEED</span>
      </div>
    </div>
  );
}
