// "Utseende" (the choices; the picker is js/looks.js): several looks of the app one can switch between, like the look buttons on the company website. A look is only a set of colours,
// corners and spacing (css/app.css, [data-look]); the list of machines can also be shown as boxes, a plain list or big pictures ([data-list]).
// The choice is remembered on this phone or computer. ?look=b&lista=bilder in the address previews a choice without saving it.
// Everything a person reads here is plain Swedish: what each choice looks like in a sentence, and one button back to how it was.
const LOOK_KEY = 'mp_look', LIST_KEY = 'mp_list';
export const LOOKS = [
  { key: 'a', name: 'Standard', text: 'Så här ser appen ut idag. Blå och lugn.' },
  { key: 'b', name: 'Industri', text: 'Orange och grafit, tydliga kanter och stora rubriker.' },
  { key: 'c', name: 'Lugn', text: 'Mjuka former, grönt och mycket luft.' },
  { key: 'd', name: 'Tät', text: 'Tätare, så att mer får plats på skärmen. Bra på dator.' },
  { key: 'e', name: 'Extra tydlig', text: 'Svart och vitt med gul markering och större text. Lättast att läsa.' },
];
export const LISTS = [
  { key: 'rutor', name: 'Rutor', text: 'Flera maskiner bredvid varandra.' },
  { key: 'lista', name: 'Lista', text: 'En maskin per rad. Tar minst plats.' },
  { key: 'bilder', name: 'Stora bilder', text: 'Stora bilder som är lätta att känna igen.' },
];
const DEFAULT_LOOK = 'a', DEFAULT_LIST = 'rutor';
const valid = (arr, k) => arr.some((x) => x.key === k);

const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, v, dflt) => { try { if (v === dflt) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* private mode: the choice just isn't remembered */ } };

export function getLook() { const v = read(LOOK_KEY); return valid(LOOKS, v) ? v : DEFAULT_LOOK; }
/** what is on the page right now (a preview from the address counts) */
export const activeLook = () => (typeof document !== 'undefined' && document.documentElement.getAttribute('data-look')) || DEFAULT_LOOK;
export const activeList = () => (typeof document !== 'undefined' && document.documentElement.getAttribute('data-list')) || DEFAULT_LIST;
export function getList() { const v = read(LIST_KEY); return valid(LISTS, v) ? v : DEFAULT_LIST; }

/** put the choice on the page (the saved one, or the one in the address when previewing) */
export function applyLooks(search = (typeof location !== 'undefined' ? location.search : '')) {
  const p = new URLSearchParams(search);
  const look = valid(LOOKS, p.get('look')) ? p.get('look') : getLook();
  const list = valid(LISTS, p.get('lista')) ? p.get('lista') : getList();
  const root = document.documentElement;
  if (look === DEFAULT_LOOK) root.removeAttribute('data-look'); else root.setAttribute('data-look', look);
  if (list === DEFAULT_LIST) root.removeAttribute('data-list'); else root.setAttribute('data-list', list);
  return { look, list };
}
export function setLook(k) { if (!valid(LOOKS, k)) return; write(LOOK_KEY, k, DEFAULT_LOOK); applyLooks(''); }
export function setList(k) { if (!valid(LISTS, k)) return; write(LIST_KEY, k, DEFAULT_LIST); applyLooks(''); }
export function resetLooks() { write(LOOK_KEY, DEFAULT_LOOK, DEFAULT_LOOK); write(LIST_KEY, DEFAULT_LIST, DEFAULT_LIST); applyLooks(''); }

