// "Dra till det gröna" - the drag-to-verify slider: the button is dragged into a green box and let go. The box is new every
// time (supabase/functions/_shared/drag-verify.js, which the server also checks the drag with). It is friction for naive
// automation and a way through for a person after failed logins - the real brake on guessing is the server-side delay and
// lockout. Made for people who are not at home with computers: one gesture, told in words, shown by a moving shadow, and a
// miss says which way and costs nothing.
import { html } from './util.js';
import { zoneFor, placed, looksHuman } from '../supabase/functions/_shared/drag-verify.js';

const START = 'Dra den blå knappen till den gröna rutan och släpp.';

export const sliderHtml = () => html`<div class="slider-box" id="slider">
  <div class="slider-say" aria-live="polite">${START}</div>
  <div class="slider hint"><div class="goal"></div><div class="ghost" aria-hidden="true">›</div>
    <div class="knob" role="slider" aria-label="Visa att du är människa: dra knappen till den gröna rutan" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">›</div></div></div>`;

/** @returns {{ trace: () => (null|{w:number, pts:[number,number][]}), reset: (challenge?: string) => void, done: () => boolean }} */
export function mountSlider(el, onDone = () => {}) {
  const track = el.querySelector('.slider');
  const knob = el.querySelector('.knob');
  const say = el.querySelector('.slider-say');
  let zone = zoneFor(''); let pts = []; let from = null; let t0 = 0; let w = 1; let x = 0; let finished = false; let trace = null;

  const tell = (text, kind = '') => { say.textContent = text; say.className = `slider-say ${kind}`; };
  const place = (v) => { x = Math.min(w, Math.max(0, v)); track.style.setProperty('--p', String(x / w)); knob.setAttribute('aria-valuenow', String(Math.round((x / w) * 100))); };
  const begin = () => {
    w = Math.max(1, track.clientWidth - knob.offsetWidth - 6); t0 = performance.now(); pts = [[0, 0]]; x = 0;
    track.classList.remove('hint', 'back');
  };
  const move = (v) => {
    place(v);
    pts.push([Math.round(performance.now() - t0), Math.round(x * 10) / 10]);
    if (pts.length > 500) pts.splice(1, 1);
    const on = placed(x / w, zone) === 'ok';
    knob.classList.toggle('on', on); tell(on ? 'Släpp nu!' : START, on ? 'ok' : '');
  };
  const again = (text) => { pts = []; track.classList.add('back'); knob.classList.remove('on'); place(0); tell(text, 'warn'); };
  const drop = () => {
    if (finished || !pts.length) return;
    from = null;
    const t = { w: Math.round(w), pts };
    const where = placed((pts[pts.length - 1][1]) / t.w, zone);
    if (where === 'short') return again('Lite för kort. Försök igen och dra längre.');
    if (where === 'long') return again('Lite för långt. Försök igen och stanna tidigare.');
    if (!looksHuman(t, zone).ok) return again('Försök en gång till, lite lugnare.');
    finished = true; trace = t;
    track.classList.add('done'); knob.textContent = '✓'; tell('Klart! Tryck på Logga in.', 'ok'); onDone(trace);
  };

  knob.addEventListener('pointerdown', (e) => {
    if (finished) return;
    begin(); from = e.clientX;
    knob.setPointerCapture(e.pointerId); e.preventDefault(); e.stopPropagation();
  });
  knob.addEventListener('pointermove', (e) => { if (from !== null) move(e.clientX - from); });
  knob.addEventListener('pointerup', () => { if (from !== null) drop(); });
  knob.addEventListener('pointercancel', () => { if (from !== null) drop(); });
  track.addEventListener('pointerdown', () => { if (!finished) tell('Håll in den blå knappen och dra den till det gröna.', 'warn'); });      // a tap beside the button
  knob.addEventListener('keydown', (e) => {                       // without a mouse or finger: arrows move, Enter lets go
    if (finished) return;
    const step = { ArrowRight: 0.04, ArrowLeft: -0.04 }[e.key];
    if (step) { e.preventDefault(); if (!pts.length) begin(); move(x + step * w); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drop(); }
  });
  return {
    trace: () => trace,
    done: () => finished,
    reset(challenge) {
      if (challenge) zone = zoneFor(challenge);
      finished = false; trace = null; pts = []; from = null; w = 1;
      track.classList.remove('done', 'back'); track.classList.add('hint'); knob.classList.remove('on'); knob.textContent = '›';
      track.style.setProperty('--lo', String(zone.lo)); track.style.setProperty('--hi', String(zone.hi));
      place(0); tell(START);
    },
  };
}
