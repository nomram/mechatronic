// "Utseende" (the choices; the picker is js/looks.js). Three independent choices, each one attribute on the page (css/app.css):
//   Stil          [data-look]     colours, corners, type      (Standard, Industri, Lugn, Papper, Blåkopia, Svart, Verkstad, Extra tydlig)
//   Täthet        [data-density]  how much fits on the screen (Normal, Tät, Mycket tät) - works with every Stil
//   Maskinlistan  [data-list]     how the machines are laid out (Kort, Rutor, Lista, Stora bilder, Små rutor, Tabell, Minimal)
// The choice is remembered on this phone or computer. ?look=g&tathet=mini&lista=tabell in the address previews a choice without saving it.
// Everything a person reads is plain Swedish: what each choice looks like in one sentence, and one button back to how it was.

export const LOOKS = [
  { key: 'a', name: 'Standard', text: 'Så här ser appen ut idag. Blå och lugn.' },
  { key: 'b', name: 'Industri', text: 'Orange och grafit, tydliga kanter och stora rubriker.' },
  { key: 'c', name: 'Lugn', text: 'Mjuka former, grönt och mycket luft.' },
  { key: 'f', name: 'Papper', text: 'Varmt papper, smala linjer och rubriker med serif.' },
  { key: 'g', name: 'Blåkopia', text: 'Mörkblått som en ritning, med skarpa hörn och siffror i ritstil.' },
  { key: 'h', name: 'Svart', text: 'Riktigt svart med grönt. Sparar batteri på moderna skärmar.' },
  { key: 'i', name: 'Verkstad', text: 'Svart och gult som varningsskyltar. Kraftigt och tydligt.' },
  { key: 'e', name: 'Extra tydlig', text: 'Svart och vitt med gul markering och större text. Lättast att läsa.' },
];
export const DENSITIES = [
  { key: 'normal', name: 'Vanlig', text: 'Som idag, med gott om plats runt allt.' },
  { key: 'tat', name: 'Tät', text: 'Mindre mellanrum, så att mer syns på skärmen.' },
  { key: 'mini', name: 'Mycket tät', text: 'Så mycket som möjligt på en gång, med små knappar och liten text.' },
];
export const LISTS = [
  { key: 'kort', name: 'Kort', text: 'Maskinkort. Tillbehör ligger bakom och kan dras till en annan maskin.' },
  { key: 'rutor', name: 'Rutor', text: 'Flera maskiner bredvid varandra.' },
  { key: 'lista', name: 'Lista', text: 'En maskin per rad. Tar mindre plats.' },
  { key: 'bilder', name: 'Stora bilder', text: 'Stora bilder som är lätta att känna igen.' },
  { key: 'smaa', name: 'Små rutor', text: 'Många små rutor med bild, nummer och status.' },
  { key: 'tabell', name: 'Tabell', text: 'Rader som i en tabell, med liten bild.' },
  { key: 'minimal', name: 'Minimal', text: 'En tunn rad per maskin, utan bilder. Tar minst plats.' },
];

// how big the cards of "Kort" are: the three buttons to the right of the filter (js/pages/dashboard.js)
export const CARD_SIZES = [
  { key: 'stora', name: 'Vanliga kort', text: 'Kort med beskrivning och tekniska data.' },
  { key: 'kompakt', name: 'Kompakta kort', text: 'Mindre kort tätare ihop, utan beskrivning.' },
  { key: 'mini', name: 'Små kort', text: 'Bara nummer, status och en liten bild.' },
];

/** the choices in one table: the page attribute, what is remembered, the address word for a preview, the one that means "as before" */
export const SETTINGS = {
  look: { attr: 'data-look', store: 'mp_look', param: 'look', dflt: 'a', items: LOOKS },
  density: { attr: 'data-density', store: 'mp_density', param: 'tathet', dflt: 'normal', items: DENSITIES },
  list: { attr: 'data-list', store: 'mp_list', param: 'lista', dflt: 'kort', items: LISTS },
  cards: { attr: 'data-cards', store: 'mp_cards', param: 'korten', dflt: 'stora', items: CARD_SIZES },
};
const valid = (s, k) => s.items.some((x) => x.key === k);
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, v, dflt) => { try { if (v === dflt) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* private mode: the choice just isn't remembered */ } };

/** the saved choice of one kind ('look' | 'density' | 'list' | 'cards') */
export function getChoice(kind) { const s = SETTINGS[kind]; const v = read(s.store); return valid(s, v) ? v : s.dflt; }
/** what is on the page right now (a preview from the address counts) */
export function activeChoice(kind) { const s = SETTINGS[kind]; return (typeof document !== 'undefined' && document.documentElement.getAttribute(s.attr)) || s.dflt; }

/** put the choices on the page: the saved ones, or the ones in the address when previewing */
export function applyLooks(search = (typeof location !== 'undefined' ? location.search : '')) {
  const p = new URLSearchParams(search); const root = document.documentElement; const out = {};
  for (const [kind, s] of Object.entries(SETTINGS)) {
    const v = valid(s, p.get(s.param)) ? p.get(s.param) : getChoice(kind);
    if (v === s.dflt) root.removeAttribute(s.attr); else root.setAttribute(s.attr, v);
    out[kind] = v;
  }
  return out;
}
const changed = () => { if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event('mp:looks')); };   // a page that draws by choice redraws
export function setChoice(kind, k) { const s = SETTINGS[kind]; if (!s || !valid(s, k)) return; write(s.store, k, s.dflt); applyLooks(''); changed(); }
export function resetLooks() { for (const s of Object.values(SETTINGS)) write(s.store, s.dflt, s.dflt); applyLooks(''); changed(); }
