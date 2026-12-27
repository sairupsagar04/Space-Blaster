// Static UI regression checks for the 2026-12-27 skill-stack pass.
// These guard the invariants Arc caught breaking before: no backdrop
// blur over the live canvas, reduced-motion exits, hover gated to real
// pointers, worst-case score/viewport handling, write-on-change HUD.
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/App.css', import.meta.url), 'utf8');
const jsx = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures += 1;
};

check('no backdrop blur while playing (frame pacing)',
  /\.app\.playing \.glass\{backdrop-filter:none/.test(css));
check('menu is left-rail briefing, not centred card',
  css.includes('.overlay-menu{place-items:center start'));
check('choreographed menu entrance with stagger',
  css.includes('@keyframes briefIn') && css.includes('animation-delay:400ms'));
check('HUD panels animate in on run start',
  css.includes('.app.playing .hud-top .panel{animation:hudIn'));
check('press feedback scale on buttons',
  css.includes('.btn:active{transform:scale(.97)}'));
check('hover lift gated to hover-capable pointers',
  css.includes('@media (hover:none)'));
check('reduced motion kills new entrances',
  /prefers-reduced-motion: reduce\)\{\s*\.card-menu/.test(css));
check('tabular numerals on changing numbers',
  css.includes('font-variant-numeric:tabular-nums'));
check('worst-case score cannot push layout',
  /\.score\{font-size:clamp\(20px,3\.2vw,32px\);white-space:nowrap;overflow:hidden/.test(css));
check('320px-class viewport rules present',
  css.includes('@media (max-width:380px)'));
check('card scrolls instead of clipping on short screens',
  css.includes('max-height:calc(var(--app-h,100dvh) - 32px);overflow-y:auto'));
check('HUD RAF writes only on change',
  jsx.includes('written.heat !== heat') && jsx.includes('written.speed !== label'));
check('phase classes reach overlay/card',
  jsx.includes('overlay-${phase}') && jsx.includes('card-${phase}'));
check('pause/resume wiring intact',
  jsx.includes("phaseRef.current === 'playing') setPhase('paused')") &&
  jsx.includes("onClick={() => setPhase('playing')}"));
check('firing cannot latch across phase change',
  jsx.includes('c.mouseFiring = false;') && jsx.includes('}, [phase]);'));

if (failures) { console.error(`\n${failures} UI check(s) failed`); process.exit(1); }
console.log('\nAll UI checks passed.');
