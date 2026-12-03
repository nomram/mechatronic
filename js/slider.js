// "Dra för att verifiera" - a drag-to-verify slider. It records the drag (time + position) so the server can check the
// movement looks like a hand (supabase/functions/_shared/drag-verify.js). It is friction for naive automation and a
// way through for a person after failed logins - the real brake on guessing is the server-side delay and lockout.
import { html } from './util.js';

export const sliderHtml = () => html`<div class="slider" id="slider" role="slider" aria-label="Dra för att verifiera att du är människa" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">
  <div class="fill"></div><div class="label">Dra för att verifiera att du är människa</div><div class="knob">›</div></div>`;

/** @returns {{ trace: () => (null|{w:number, pts:[number,number][]}), reset: () => void, done: () => boolean }} */
export function mountSlider(el, onDone = () => {}) {
  const knob = el.querySelector('.knob');
  const fill = el.querySelector('.fill');
  const label = el.querySelector('.label');
  let pts = []; let startX = 0; let t0 = 0; let dragging = false; let finished = false; let trace = null; let w = 0;

  const travel = () => Math.max(1, el.clientWidth - knob.offsetWidth - 8);
  const setX = (x) => { knob.style.transform = `translateX(${x}px)`; fill.style.width = `${x + knob.offsetWidth + 4}px`; el.setAttribute('aria-valuenow', String(Math.round((x / w) * 100))); };

  knob.addEventListener('pointerdown', (e) => {
    if (finished) return;
    dragging = true; w = travel(); startX = e.clientX; t0 = performance.now(); pts = [[0, 0]];
    knob.setPointerCapture(e.pointerId); e.preventDefault();
  });
  knob.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const x = Math.min(w, Math.max(0, e.clientX - startX));
    pts.push([Math.round(performance.now() - t0), Math.round(x * 10) / 10]);
    if (pts.length > 500) pts.splice(1, 1);
    setX(x);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    const last = pts[pts.length - 1];
    if (last && last[1] >= w * 0.95) {
      finished = true; trace = { w: Math.round(w), pts: [...pts, [last[0] + 30, Math.round(w)]] };
      el.classList.add('done'); label.textContent = 'Verifierad'; setX(w); onDone(trace);
    } else { setX(0); pts = []; }
  };
  knob.addEventListener('pointerup', end);
  knob.addEventListener('pointercancel', end);
  return {
    trace: () => trace,
    done: () => finished,
    reset() { finished = false; trace = null; pts = []; el.classList.remove('done'); label.textContent = 'Dra för att verifiera att du är människa'; setX(0); },
  };
}
