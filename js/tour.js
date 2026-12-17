// A short first-run guide for new staff: shown once per browser after the first login, and again from the account menu ("Visa guiden").
import { html, asHtml } from './util.js';
import { openDialog, icon } from './ui.js';

const KEY = 'mp_tour_v1';
const STEPS = [
  ['Välkommen till Maskinpark', 'Här ser du hela maskinparken: vilka maskiner som är lediga, uthyrda eller på service, och vad som behöver göras. Guiden tar en minut.', 'home'],
  ['Maskiner', 'Tryck på en maskin för att se manual, bilder, historik och service. Där finns också knapparna Hyr ut, Service och Boka.', 'machine'],
  ['Skanna QR-koden', 'Varje maskin har en QR-kod. Under Skanna öppnar du maskinen direkt med kameran. Kunder som skannar ser bara status och manual, inget mer.', 'qr'],
  ['Kalendern', 'Alla bokningar, uthyrningar och servicetillfällen finns i Kalender. Tryck på en dag eller dra över flera dagar för att boka.', 'calendar'],
  ['Assistenten', 'Fråga på vanlig svenska, till exempel "hur ofta byter jag hydraulolja på IC325?". Assistenten svarar utifrån manualerna och visar vilken sida den hittade svaret på.', 'search'],
  ['Hjälp och inställningar', 'Under person-ikonen uppe till höger byter du lösenord, lägger in ditt mobilnummer för SMS, väljer tema och stor text, och öppnar den här guiden igen. Tryck Esc för att gå tillbaka.', 'user'],
];

export const tourDone = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return true; } };
const markDone = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode: it may show again, harmless */ } };

export async function openTour() {
  let i = 0;
  const view = () => {
    const [title, text, ic] = STEPS[i];
    return html`<div class="stack" style="gap:14px;text-align:center;align-items:center">
      <div style="color:var(--accent)">${icon(ic, 44)}</div><h2>${title}</h2><p>${text}</p>
      <div class="muted">${i + 1} av ${STEPS.length}</div>
      <div class="actions" style="justify-content:center">
        <button class="btn text" data-act="skip">Hoppa över</button>
        ${i > 0 ? html`<button class="btn" data-act="prev">Tillbaka</button>` : ''}
        <button class="btn primary" data-act="next">${i === STEPS.length - 1 ? 'Klart' : 'Nästa'}</button></div></div>`;
  };
  let dlgRoot = null;
  const paint = () => { if (dlgRoot) dlgRoot.innerHTML = asHtml(view()); };
  await openDialog({
    body: html`<div id="tour-body">${view()}</div>`,
    onOpen: (d) => { dlgRoot = d.querySelector('#tour-body'); },
    on: {
      next: (el, e, c) => { if (i >= STEPS.length - 1) { markDone(); c.close(); } else { i++; paint(); } },
      prev: () => { if (i > 0) { i--; paint(); } },
      skip: (el, e, c) => { markDone(); c.close(); },
    },
  });
  markDone();
}
