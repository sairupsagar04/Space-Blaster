import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Hand, MousePointer2, Pause, Play, RotateCcw, Shield, Volume2, VolumeX } from 'lucide-react';
import { useHandTracking } from './hooks/useHandTracking';
import GameScene from './GameScene';
import { setMuted, sfx } from './game/audio.js';
import './App.css';

const KILLS_PER_LEVEL = 10;
const START_LIVES = 3;

export default function App() {
  const controlRef = useRef({
    handX: 0, handY: 0, handActive: false, handFiring: false,
    mouseX: 0, mouseY: 0, mouseFiring: false, keyFiring: false,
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
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const level = Math.floor(kills / KILLS_PER_LEVEL) + 1;
  const levelProgress = (kills % KILLS_PER_LEVEL) / KILLS_PER_LEVEL;

  const start = useCallback(() => {
    entities.current = { lasers: [], enemies: [], explosions: [] };
    setEntities(entities.current);
    setScore(0); setKills(0); setLives(START_LIVES); setCombo(1);
    setResetKey((k) => k + 1);
    setPhase('playing');
    sfx.start();
  }, []);

  const onKill = useCallback((points) => {
    setCombo((c) => {
      const next = Math.min(8, c + 1);
      setScore((s) => s + points * c);
      return next;
    });
    setKills((k) => {
      const next = k + 1;
      if (next % KILLS_PER_LEVEL === 0) sfx.levelUp();
      return next;
    });
    clearTimeout(comboTimer.current);
    comboTimer.current = setTimeout(() => setCombo(1), 3500);
  }, []);

  const onBreach = useCallback(() => {
    setCombo(1);
    setLives((l) => {
      const next = l - 1;
      if (next <= 0) {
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
    const down = (e) => { if (e.button === 0) controlRef.current.mouseFiring = true; };
    const up = () => { controlRef.current.mouseFiring = false; };
    const key = (downEvent) => (e) => {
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
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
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

  const controlMode = detected ? 'hand' : 'mouse';

  return (
    <div className="app">
      <GameScene
        controlRef={controlRef}
        playing={phase === 'playing'}
        level={level}
        onKill={onKill}
        onBreach={onBreach}
        entities={entities}
        setEntities={setEntities}
        resetKey={resetKey}
      />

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
            <div className="meter" role="progressbar" aria-label={`Progress to level ${level + 1}`} aria-valuemin={0} aria-valuemax={KILLS_PER_LEVEL} aria-valuenow={kills % KILLS_PER_LEVEL}><i style={{ width: `${levelProgress * 100}%` }} /></div>
          </div>

          <div className="panel glass right">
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
              : <><MousePointer2 size={14} /> Move mouse to steer · hold click or SPACE to fire</>}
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
        <div className="crosshair"><Crosshair size={34} /></div>
      )}

      {/* Overlays */}
      {phase !== 'playing' && (
        <div className="overlay">
          <div className="card glass" role="dialog" aria-modal="true" aria-label={phase}>
            {phase === 'menu' && (
              <>
                <div className="eyebrow">GARGANTUA SECTOR DEFENCE</div>
                <h1 className="menu-title" string="split" string-split="line[center]|char-line[start]">Space <em>Blaster</em></h1>
                <p>Hostiles are riding the accretion disk toward the station. Steer with your hand — pinch to fire — or fall back to mouse and click. Don't let them through.</p>
                <div className="legend">
                  <span><i className="sw drone" /> Drone · 100</span>
                  <span><i className="sw dart" /> Dart · 150 · from L2</span>
                  <span><i className="sw tank" /> Tank · 300 · 4 HP · from L3</span>
                </div>
                <div className="telemetry" aria-hidden="true"><span>SECTOR 07</span><span>ORBIT STABLE</span><span>THREAT RISING</span></div>
                <button type="button" className="btn" onClick={start} autoFocus><Play size={16} /> Launch</button>
                <div className="keys"><span><kbd>Enter</kbd> launch</span><span><kbd>Space</kbd> fire</span><span><kbd>P</kbd> pause</span><span><kbd>M</kbd> mute</span></div>
                {highScore > 0 && <div className="best">BEST {highScore.toString().padStart(6, '0')}</div>}
              </>
            )}
            {phase === 'paused' && (
              <>
                <div className="eyebrow">HOLDING POSITION</div>
                <h1>Paused</h1>
                <p>Score {score.toLocaleString()} · Level {level} · {lives} hull remaining.</p>
                <button type="button" className="btn" onClick={() => setPhase('playing')} autoFocus><Play size={16} /> Resume</button>
                <button type="button" className="btn ghost" onClick={start}><RotateCcw size={15} /> Restart</button>
              </>
            )}
            {phase === 'gameover' && (
              <>
                <div className="eyebrow">STATION OVERRUN</div>
                <h1>Game <em>Over</em></h1>
                <p>Final score <strong>{score.toLocaleString()}</strong> · {kills} kills · reached level {level}.</p>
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
