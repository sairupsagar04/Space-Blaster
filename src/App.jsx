import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Hand, MousePointer2, Pause, Play, RotateCcw, Shield, Volume2, VolumeX } from 'lucide-react';
import { useHandTracking } from './hooks/useHandTracking';
const GameScene = lazy(() => import('./GameScene')); // shell + menu paint before three.js arrives
import { setMuted, sfx } from './game/audio.js';
import './App.css';

const KILLS_PER_LEVEL = 10;
const START_LIVES = 3;

export default function App() {
  const controlRef = useRef({
    handX: 0, handY: 0, handActive: false, handFiring: false,
    mouseX: 0, mouseY: 0, mouseFiring: false, keyFiring: false,
    keyX: 0, keyY: 0, keys: new Set(),
  });
  const { videoRef, status, detected } = useHandTracking(controlRef);
  const entities = useRef({ lasers: [], enemies: [], explosions: [] });
  const [, setEntities] = useState(entities.current);

  const [phase, setPhase] = useState('menu'); // menu | playing | paused | gameover
  const [score, setScore] = useState(0);
  const [kills, setKills] = useState(0);
  const [lives, setLives] = useState(START_LIVES);
  const [combo, setCombo] = useState(1);
  const [mutedUi, setMutedUi] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [highScore, setHighScore] = useState(() => Number(localStorage.getItem('space-blaster-high') || 0));
  const comboTimer = useRef(null);
  const crosshairRef = useRef(null);
  const statsRef = useRef({ shots: 0, hits: 0, bestCombo: 1 });
  const [comboKey, setComboKey] = useState(0);
  const [flashKey, setFlashKey] = useState(0);
  const [banner, setBanner] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [finalStats, setFinalStats] = useState(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const level = Math.floor(kills / KILLS_PER_LEVEL) + 1;
  const levelProgress = (kills % KILLS_PER_LEVEL) / KILLS_PER_LEVEL;

  const start = useCallback(() => {
    entities.current = { lasers: [], enemies: [], explosions: [] };
    setEntities(entities.current);
    setScore(0); setKills(0); setLives(START_LIVES); setCombo(1);
    statsRef.current = { shots: 0, hits: 0, bestCombo: 1 };
    setBanner(null); setFinalStats(null); setAnnounce('Launch. Hostiles inbound.');
    setResetKey((k) => k + 1);
    setPhase('playing');
    sfx.start();
  }, []);

  const onKill = useCallback((points) => {
    setCombo((c) => {
      const next = Math.min(8, c + 1);
      statsRef.current.bestCombo = Math.max(statsRef.current.bestCombo, next);
      setScore((s) => s + points * c);
      return next;
    });
    setComboKey((k) => k + 1);
    setKills((k) => {
      const next = k + 1;
      if (next % KILLS_PER_LEVEL === 0) {
        sfx.levelUp();
        const lvl = next / KILLS_PER_LEVEL + 1;
        setBanner({ level: lvl, key: next });
        setAnnounce(`Level ${lvl}. Hostiles faster.`);
        setTimeout(() => setBanner(null), 1800);
      }
      return next;
    });
    clearTimeout(comboTimer.current);
    comboTimer.current = setTimeout(() => setCombo(1), 3500);
  }, []);

  const onBreach = useCallback(() => {
    setCombo(1);
    setFlashKey((k) => k + 1);
    setLives((l) => {
      const next = l - 1;
      setAnnounce(next <= 0 ? 'Station overrun. Game over.' : `Hull breach. ${next} hull remaining.`);
      if (next <= 0) {
        const st = statsRef.current;
        setFinalStats({ ...st, accuracy: st.shots ? Math.round((st.hits / st.shots) * 100) : 0 });
        setPhase('gameover');
        sfx.gameOver();
        setScore((s) => {
          if (s > Number(localStorage.getItem('space-blaster-high') || 0)) {
            localStorage.setItem('space-blaster-high', String(s));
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
    const move = (e) => {
      controlRef.current.mouseX = (e.clientX / window.innerWidth) * 2 - 1;
      controlRef.current.mouseY = -((e.clientY / window.innerHeight) * 2 - 1);
    };
    const down = (e) => {
      // Only gameplay clicks fire. Clicks on Resume/Launch/pause buttons must
      // not latch mouseFiring (that left firing state stuck across pause).
      if (e.button === 0 && phaseRef.current === 'playing' && !e.target.closest('button')) {
        controlRef.current.mouseFiring = true;
      }
    };
    const up = () => { controlRef.current.mouseFiring = false; };
    const clearFiring = () => {
      controlRef.current.mouseFiring = false;
      controlRef.current.keyFiring = false;
      controlRef.current.handFiring = false;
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
      if (downEvent && e.code === 'Enter' && phaseRef.current !== 'playing') start();
    };
    const kd = key(true);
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
    controlRef.current.mouseFiring = false;
    controlRef.current.keyFiring = false;
    controlRef.current.handFiring = false;
  }, [phase]);

  const controlMode = detected ? 'hand' : 'mouse';
  const coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

  useEffect(() => {
    if (phase !== 'playing') return undefined;
    let raf;
    const tick = () => {
      const c = controlRef.current;
      const x = c.handActive ? c.handX : c.mouseX;
      const y = c.handActive ? c.handY : c.mouseY;
      if (crosshairRef.current) {
        crosshairRef.current.style.transform =
          `translate(${(x * 0.5 + 0.5) * window.innerWidth}px, ${(-y * 0.5 + 0.5) * window.innerHeight}px) translate(-50%,-50%)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  return (
    <div className={`app ${phase === 'playing' ? 'playing' : ''}`}>
      <div className="sr-only" aria-live="polite">{announce}</div>
      {flashKey > 0 && <div key={flashKey} className="damage-flash" aria-hidden="true" />}
      {banner && phase === 'playing' && (
        <div key={banner.key} className="level-banner" aria-hidden="true">LEVEL {banner.level}</div>
      )}
      <Suspense fallback={<div className="scene-loading" aria-busy="true">CALIBRATING SECTOR…</div>}>
      <GameScene
        controlRef={controlRef}
        playing={phase === 'playing'}
        level={level}
        onKill={onKill}
        onBreach={onBreach}
        entities={entities}
        setEntities={setEntities}
        resetKey={resetKey}
        frozen={phase === 'paused'}
        onShoot={() => { statsRef.current.shots += 1; }}
        onHit={() => { statsRef.current.hits += 1; }}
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
            <div className="sub" aria-live="polite">LEVEL {level} · COMBO ×{combo} · BEST {highScore.toString().padStart(6, '0')}</div>
            {combo > 1 && <div className="combo-bar" aria-hidden="true"><i key={comboKey} /></div>}
            <div className="meter" role="progressbar" aria-label={`Progress to level ${level + 1}`} aria-valuemin={0} aria-valuemax={KILLS_PER_LEVEL} aria-valuenow={kills % KILLS_PER_LEVEL}><i style={{ width: `${levelProgress * 100}%` }} /></div>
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
          </div>
        </div>

        <div className="hud-bottom">
          <div className="panel glass hint">
            {controlMode === 'hand'
              ? <><Hand size={14} /> Move hand to steer · pinch thumb + index to fire</>
              : coarse
                ? <><MousePointer2 size={14} /> Drag to steer · hold touch to fire</>
                : <><MousePointer2 size={14} /> Move mouse or WASD/arrows to steer · hold click or SPACE to fire</>}
            <span className="sep">·</span> P pause <span className="sep">·</span> M mute
          </div>
          <div className="hud-actions">
            {phase === 'playing' && (
              <button type="button" className="icon-btn glass" onClick={() => setPhase('paused')} aria-label="Pause"><Pause size={16} /></button>
            )}
            <button type="button" className="icon-btn glass" onClick={toggleMute} aria-label={mutedUi ? "Unmute" : "Mute"} aria-pressed={mutedUi}>
              {mutedUi ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
          </div>
        </div>
      </div>

      {/* Crosshair follows control mode */}
      {phase === 'playing' && (
        <div className="crosshair" ref={crosshairRef} aria-hidden="true"><Crosshair size={34} /></div>
      )}

      {/* Overlays */}
      {phase !== 'playing' && (
        <div className="overlay">
          <div className="card glass" role="dialog" aria-modal="true" aria-labelledby="card-title">
            {phase === 'menu' && (
              <>
                <h1 id="card-title" className="menu-title" string="split" string-split="line[center]|char-line[start]">Space <em>Blaster</em></h1>
                <p>Asteroids are riding the accretion disk toward the station. Steer with your hand — pinch to fire — or fall back to mouse and click. Don't let them through.</p>
                <div className="legend">
                  <span><i className="sw drone" /> Drone rock · 100</span>
                  <span><i className="sw dart" /> Dart rock · 150 · from L2</span>
                  <span><i className="sw tank" /> Tank rock · 300 · 4 HP · from L3</span>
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
                <div className="keys"><span><kbd>Enter</kbd> launch</span><span><kbd>WASD</kbd> steer</span><span><kbd>Space</kbd> fire</span><span><kbd>P</kbd> pause</span><span><kbd>M</kbd> mute</span></div>
                {highScore > 0 && <div className="best">BEST {highScore.toString().padStart(6, '0')}</div>}
              </>
            )}
            {phase === 'paused' && (
              <>
                <h1 id="card-title">Paused</h1>
                <p>Score {score.toLocaleString()} · Level {level} · {lives} hull remaining.</p>
                <button type="button" className="btn" onClick={() => setPhase('playing')} autoFocus><Play size={16} /> Resume</button>
                <button type="button" className="btn ghost" onClick={start}><RotateCcw size={15} /> Restart</button>
              </>
            )}
            {phase === 'gameover' && (
              <>
                <h1 id="card-title">Game <em>Over</em></h1>
                <p>Final score <strong>{score.toLocaleString()}</strong> · {kills} kills · reached level {level}.</p>
                {finalStats && (
                  <div className="final-stats">
                    <span>ACCURACY<strong>{finalStats.accuracy}%</strong></span>
                    <span>SHOTS<strong>{finalStats.shots}</strong></span>
                    <span>BEST COMBO<strong>×{finalStats.bestCombo}</strong></span>
                  </div>
                )}
                {score >= highScore && score > 0 && <div className="best gold">NEW BEST SCORE</div>}
                <button type="button" className="btn" onClick={start} autoFocus><RotateCcw size={16} /> Fly Again</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Webcam mirror */}
      <div className="cam glass">
        <video ref={videoRef} muted playsInline />
        <span>CAM FEED</span>
      </div>
    </div>
  );
}
