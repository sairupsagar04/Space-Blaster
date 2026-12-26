# Space Blaster — Gargantua Sector Defence

A hand-tracked 3D arcade defence game set at the edge of a black hole.
Hostiles ride the accretion disk toward your station — steer your ship with
your hand, pinch to fire, and don't let them through.

Built with React, Three.js (react-three-fiber), MediaPipe Hands, and a
WebAudio synth for sound. No audio or model assets — everything is generated
in code.

## Play

| Input | Action |
|---|---|
| Move hand in front of camera | Steer |
| Pinch thumb + index finger | Fire |
| Mouse move / hold click, or `WASD`/arrows | Steer / fire (fallback) |
| `SPACE` | Fire |
| `SHIFT` or `E` | Dash / boost (2.2 s cooldown) |
| Touch: left thumb / right thumb | Virtual joystick steer / aim + fire |
| `P` or `ESC` | Pause |
| `R` | Instant restart |
| `M` | Mute (persisted) |
| `ENTER` | Start / restart |

Camera access is optional — without it, the game runs on mouse control.

## Gameplay

- **3 hull points + shield.** The shield absorbs one breach, then
  recharges over 12 s; further breaches cost hull.
- **Heat.** Sustained fire overheats the cannons and locks them until
  they cool — pace your shots.
- **Dash.** A short boost burst with FOV kick; the starfield streams
  faster while boosting.
- **Waves** every 10 kills. Difficulty (spawn rate, rock speed, class
  mix) ramps continuously *within* each wave, so wave boundaries are
  milestones, not cliffs; the banner calls out what's inbound.
- **Enemy classes**
  - *Drone* — 100 pts, standard approach.
  - *Dart* — 150 pts, fast, weaves side to side (from level 2).
  - *Tank* — 300 pts, 4 HP, slow and large (from level 3).
- **Combo multiplier** up to ×8 for consecutive kills within 3.5 s.
  Kill pitch rises a semitone per combo step, so a hot streak is audible.
- **Graze bonus.** A tracer that shaves past a rock without hitting earns
  +15 (once per tracer) with a cyan spark and tick.
- **Reticle meters.** Heat (outer arc) and dash charge (inner arc) sweep
  around the crosshair; a hitmarker flashes on damaging hits.
- **High score and best wave** saved in `localStorage`; game over shows
  the next unlock/milestone and how many more kills it needs.

## The black hole

The backdrop is a Gargantua-style black hole rendered in the 3D scene:
a pure-black event horizon, a glowing photon ring, and a 2,600-particle
accretion disk orbiting with Kepler motion (inner particles orbit faster).
The far side of the disk is drawn a second time, bent up and over the
horizon — a stylised take on gravitational lensing, the signature look
from *Interstellar*. It also lights the scene: the warm point light on the
ship and enemies comes from the disk.

## Run locally

```bash
npm install
npm run dev
```

Open the printed URL and allow camera access for hand tracking
(or just play with the mouse).

```bash
npm run build     # production build
npm run preview   # preview the build
```

## Architecture

- `src/GameScene.jsx` — the 3D world: black hole, player ship, enemies,
  lasers, explosions, spawning, and real 3D collision. Entity state lives
  in refs and updates imperatively per frame; movement is delta-time based,
  so game speed is identical at any refresh rate.
- `src/App.jsx` — game phases (menu / playing / paused / game over), score,
  lives, levels, combo, HUD, and mouse/keyboard fallback controls.
- `src/hooks/useHandTracking.js` — MediaPipe Hands via CDN; writes smoothed
  control state into a shared ref so React never re-renders at camera rate.
  Pinch detection uses hysteresis to stop firing flicker.
- `src/game/audio.js` — retro SFX synthesised with WebAudio (laser, hits,
  breach alarm, level-up, game over). No audio files.

## Notes

- Hand tracking needs good light and a visible palm; the HUD shows
  `NEURAL LOCK ACTIVE` when your hand is tracked.
- Originally a first-year full-stack project; upgraded with a full game
  loop, enemy classes, sound, fallback controls, and the black-hole scene.
