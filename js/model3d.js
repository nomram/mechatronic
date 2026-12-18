// 3D models of the machines and equipment: a picture with a "3D" button. Pressing it fetches the model (never before) and opens the
// viewer in js/viewer3d.js: turn, move, walk around in first person, full screen. The background of the view is the page's own, light
// or dark. Machines with a heavy model get a "Ladda hög kvalitet" button: the light model is shown at once, the big one on request.
// Formats and how a model is made: scripts/glb-to-bkm.mjs. Models in models/ are served from this site; the MR C 30 light model is
// the one on the Betongakuten website (CORS open, allowed in the Content-Security-Policy).
import { html, raw } from './util.js';

const BTK = 'https://nomram.github.io/btkwsite/next/assets/3d/';
const still = (name) => ({ l: `img/models/3d/${name}-l.webp`, d: `img/models/3d/${name}-d.webp` });

/** model code -> what to show. A variant is one version of the machine (the ST-5 with and without weighing cells). */
export const MODELS_3D = {
  MRC30: {
    title: 'Marini MR C 30',
    note: 'Larvfotsburen riggen med kraftaggregat. Den snabba modellen visas direkt; hög kvalitet är hela konstruktionen med alla detaljer.',
    variants: [{ name: 'MR C 30', src: `${BTK}marini-mr-c-30.bkm`, hq: 'models/mr-c-30-hq.bkm', hqsize: '6,7 MB', poster: still('MRC30'), autoYaw: true }],
  },
  ST5OV: {
    title: 'Ahlm Maskin ST-5 OV',
    note: 'Silon med skruv, vibrator och pekskärm. Välj utförande: med eller utan vågceller under vägramen.',
    variants: [
      { name: 'Med vågcell', src: 'models/st5-ov-vagcell.bkm', poster: still('ST5OV-vagcell'), autoYaw: false },
      { name: 'Utan vågcell', src: 'models/st5-ov.bkm', poster: still('ST5OV-utan'), autoYaw: false },
    ],
  },
  'DPV-H': {
    title: 'Jean Lutz DPV-H',
    note: 'Flödes- och volymvisare för pumparna. Skärm, väljare och anslutningarna E2 till E5 som på riktiga enheten.',
    variants: [{ name: 'DPV-H', src: 'models/dpv-h.bkm', poster: still('DPV-H'), autoYaw: false, noWalk: true }],
  },
  'FM-H': {
    title: 'Häny flödesmätare FLOW 38',
    note: 'DN25 / PN100 med Rp 1-anslutningar, display och fast kabel, byggd efter den riktiga flödesmätaren.',
    variants: [{ name: 'FLOW 38', src: 'models/fm-h.bkm', poster: still('FM-H'), autoYaw: false, noWalk: true }],
  },
};

export const has3d = (code) => Object.prototype.hasOwnProperty.call(MODELS_3D, String(code || ''));

const CUBE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5 12 12l8-4.5M12 12v9"/></svg>';

/** attributes that tell the viewer what to load for one variant (data-lq / data-hq: light and big file) */
const figAttrs = (v) => ({ src: v.src, hq: v.hq || '', hqsize: v.hqsize || '', nowalk: v.noWalk ? '1' : '', autoyaw: v.autoYaw === false ? '0' : '1' });

/** The panel for a model code, or null. `html` is placed in the page and `mount(root)` wires it (it loads the viewer code, not the model). */
export function model3dPanel(code) {
  if (!has3d(code)) return null;
  const spec = MODELS_3D[code]; const first = spec.variants[0]; const a = figAttrs(first);
  const markup = html`<section class="card model3d" aria-label="3D-modell: ${spec.title}" data-model3d="${code}">
    <div class="row wrap"><h2 class="grow">3D-modell</h2>
      ${spec.variants.length > 1 ? html`<div class="seg" role="group" aria-label="Utförande">${spec.variants.map((v, i) => html`<button type="button" class="m3d-variant" data-variant="${i}" aria-pressed="${i === 0}">${v.name}</button>`)}</div>` : ''}</div>
    <p class="muted small">${spec.note}</p>
    <figure class="m3d" data-src="${a.src}" data-hq="${a.hq}" data-hqsize="${a.hqsize}" data-nowalk="${a.nowalk}" data-autoyaw="${a.autoyaw}" data-label="${spec.title}">
      <div class="m3d__pic"><img class="m3d-lt" src="${first.poster.l}" alt="${spec.title}" width="1200" height="900" loading="lazy" decoding="async"><img class="m3d-dk" src="${first.poster.d}" alt="" width="1200" height="900" loading="lazy" decoding="async"></div>
      <button type="button" class="m3d__go" aria-label="Visa ${spec.title} i 3D">${raw(CUBE)}<span class="m3d__got"><strong>Visa i 3D</strong><small>Vrid, flytta och gå runt</small></span></button>
    </figure></section>`;
  return {
    html: markup,
    async mount(root) {
      const panel = root.querySelector(`[data-model3d="${code}"]`); if (!panel) return;
      const fig = panel.querySelector('figure.m3d'); const lt = fig.querySelector('.m3d-lt'); const dk = fig.querySelector('.m3d-dk');
      let viewer; try { viewer = await import('./viewer3d.js'); } catch { fig.querySelector('.m3d__go').hidden = true; return; }       // no 3D: the picture stays
      if (!viewer.mount(fig)) return;
      // the version buttons: change the picture and what the 3D button loads; an open view is closed so the new one can be opened
      panel.addEventListener('click', (e) => {
        const b = e.target.closest('.m3d-variant'); if (!b) return;
        const v = spec.variants[Number(b.dataset.variant)]; if (!v) return;
        const close = fig.querySelector('.m3d__btn[aria-label="Tillbaka till bilden"]'); if (fig.classList.contains('is-3d') && close) close.click();
        const x = figAttrs(v); fig.setAttribute('data-src', x.src); fig.setAttribute('data-lq', x.src); fig.setAttribute('data-hq', x.hq); fig.setAttribute('data-hqsize', x.hqsize); fig.setAttribute('data-nowalk', x.nowalk); fig.setAttribute('data-autoyaw', x.autoyaw);
        lt.src = v.poster.l; dk.src = v.poster.d;
        panel.querySelectorAll('.m3d-variant').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      });
    },
  };
}
