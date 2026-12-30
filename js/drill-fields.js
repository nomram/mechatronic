// The "which drill unit?" part of a rental of the MR C 30, shared by the customer's request form and the staff's booking dialog.
// The rules and the words are in modules/drill-units.js.
import { html, modelPic } from './util.js';
import { DRILL_UNITS, DRILL_HELP, mountedText } from '../modules/drill-units.js';

/** `state` = { chosen: string[], mount: string, own: boolean }, `mounted` = the model code that is on the rig today ('' = none) */
export const drillFields = (state, mounted) => html`<div class="drill stack">
  <p class="drill-now">${mountedText(mounted)} <b>Välj vad du vill ha.</b> Tar du båda monterar vi en och skickar med den andra.</p>
  ${DRILL_UNITS.map((u) => html`<label class="check drill-row"><input type="checkbox" data-drill="${u.model}" ${state.chosen.includes(u.model) ? 'checked' : ''}>
    ${modelPic(u.model, { cls: 'drill-pic', size: 56 })}<span><b>${u.label}</b><span class="muted small">${u.advice}</span></span></label>`)}
  <label class="check drill-row"><input type="checkbox" data-drill-own ${state.own ? 'checked' : ''}><span><b>Använd egen</b><span class="muted small">Jag har en egen rotator eller borrhammare.</span></span></label>
  <div class="drill-mount${state.chosen.length > 1 && !state.own ? '' : ' hidden'}" role="group" aria-label="Vilken ska sitta monterad?"><span>Vilken ska sitta monterad?</span>
    ${DRILL_UNITS.map((u) => html`<label class="check"><input type="radio" name="drillmount" value="${u.model}" ${state.mount === u.model ? 'checked' : ''}> ${u.label}</label>`)}</div>
  <p class="muted small">${DRILL_HELP}</p></div>`;

/** keep the state (an object, or a function giving the current one) in step with the ticks; "which one is mounted?" shows when both are chosen */
export function wireDrill(box, current) {
  box.addEventListener('change', (e) => {
    const t = e.target; const state = typeof current === 'function' ? current() : current; if (!state) return;
    if (t.dataset.drill) {
      state.chosen = t.checked ? [...new Set([...state.chosen, t.dataset.drill])] : state.chosen.filter((x) => x !== t.dataset.drill);
      if (t.checked) state.own = false;
    } else if (t.hasAttribute('data-drill-own')) {
      state.own = t.checked; if (t.checked) state.chosen = [];
    } else if (t.name === 'drillmount') state.mount = t.value;
    else return;
    if (!state.chosen.includes(state.mount)) state.mount = state.chosen[0] || '';
    for (const x of box.querySelectorAll('[name="drillmount"]')) x.checked = x.value === state.mount;
    for (const x of box.querySelectorAll('[data-drill]')) x.checked = state.chosen.includes(x.dataset.drill);
    const own = box.querySelector('[data-drill-own]'); if (own) own.checked = state.own;
    const m = box.querySelector('.drill-mount'); if (m) m.classList.toggle('hidden', state.own || state.chosen.length < 2);
  });
}
