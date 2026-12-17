// Katalog: the product catalogue. Search finds exactly what was typed first, then similar items, then "Menade du ...?".
// Admins import the stock app's CSV here (parsed in the browser; the database function does the writing).
import { html, delegate, $, debounce } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { mapProductRows } from '../../modules/product-import.js';
import * as logger from '../logger.js';

export async function render(ctx) {
  const { api } = ctx;
  const mem = ctx.mem || { get: (k, d) => d, set() {} };
  const q0 = ctx.query.q || mem.get('q', '');          // a search made before opening something is still there when you come back
  const count = await api.products.count();

  const row = (p, i) => html`<div data-act="open" data-i="${i}" style="cursor:pointer"><div class="grow"><b>${p.part_number}</b> <span>${p.name_sv || p.name_en}</span>
      <div class="muted">${[p.manufacturer, p.name_sv && p.name_en && p.name_en !== p.name_sv ? p.name_en : '', p.alt_numbers].filter(Boolean).join(' · ')}</div></div>${icon('next', 20)}</div>`;

  return {
    title: 'Katalog',
    html: html`<div class="stack">
      <div class="row wrap"><h1 class="grow">Katalog</h1><span class="muted">${count} artiklar</span>
        ${ctx.isAdmin ? html`<label class="btn" style="cursor:pointer">${icon('upload', 18)} Importera CSV<input id="csv" type="file" accept=".csv,text/csv" class="sr"></label>` : ''}</div>
      <div class="search" style="max-width:none;margin:0"><span class="ico">${icon('search')}</span>
        <input id="q" type="search" placeholder="Artikelnummer eller namn - t.ex. 714.842 eller kolvtätning" value="${q0}" autocomplete="off" autofocus></div>
      <div id="out" class="stack"></div>
    </div>`,
    mount(root) {
      const out = $('#out', root); const input = $('#q', root);
      let shown = [];
      const show = (r, q) => {
        shown = [...r.exact, ...r.similar];
        if (!q) { out.innerHTML = html`<div class="empty">Sök på ett artikelnummer eller ett namn. Du kan skriva 714.842, 714 842 eller 714842 - det blir samma sak.</div>`.__raw; return; }
        const hasAny = r.exact.length || r.similar.length;
        out.innerHTML = html`
          ${r.didYouMean ? html`<div class="banner">Menade du <a href="#" data-act="dym" data-q="${r.didYouMean}"><b>${r.didYouMean}</b></a>?</div>` : ''}
          ${r.exact.length ? html`<div><h3>Träffar (${r.exact.length})</h3><div class="card" style="margin-top:8px"><div class="list">${r.exact.map((p, i) => row(p, i))}</div></div></div>` : ''}
          ${r.similar.length ? html`<div><h3>Liknande</h3><div class="card" style="margin-top:8px"><div class="list">${r.similar.map((p, i) => row(p, r.exact.length + i))}</div></div></div>` : ''}
          ${!hasAny ? html`<div class="empty">Inga artiklar matchar "${q}".</div>` : ''}`.__raw;
      };
      const run = async () => {
        const q = input.value.trim();
        try { show(q ? await api.products.search(q) : { exact: [], similar: [], didYouMean: '' }, q); } catch (e) { toast(e.message, { error: true }); }
      };
      input.addEventListener('input', debounce(() => { mem.set('q', input.value); run(); }, 180));
      run();

      delegate(root, {
        dym: (el) => { input.value = el.dataset.q; run(); },
        open: async (el) => {
          const p = shown[Number(el.dataset.i)]; if (!p) return;
          await openDialog({
            body: html`<div class="row"><h2 class="grow">${p.part_number}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
              <dl class="kv"><dt>Namn</dt><dd>${p.name_sv || '-'}</dd><dt>English</dt><dd>${p.name_en || '-'}</dd><dt>Tillverkare</dt><dd>${p.manufacturer || '-'}</dd>
                <dt>Andra nummer</dt><dd>${p.alt_numbers || '-'}</dd>${p.comments ? html`<dt>Kommentar</dt><dd>${p.comments}</dd>` : ''}</dl>
              <div class="actions">${p.link ? html`<a class="btn" href="${p.link}" target="_blank" rel="noopener noreferrer">Öppna länk</a>` : ''}<button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera artikelnummer</button></div>`,
            on: { copy: async () => { try { await navigator.clipboard.writeText(p.part_number); toast('Kopierat'); } catch { toast(p.part_number); } } },
          });
        },
      });

      const file = $('#csv', root);
      if (file) file.addEventListener('change', async () => {
        const f = file.files[0]; file.value = '';
        if (!f) return;
        if (f.size > 20 * 1024 * 1024) return toast('Filen är för stor (max 20 MB).', { error: true });
        if (!window.Papa) return toast('CSV-läsaren kunde inte laddas.', { error: true });
        window.Papa.parse(f, {
          header: true, skipEmptyLines: true,
          complete: async (res) => {
            const m = mapProductRows(res.data);
            logger.info('CSV inläst:', res.data.length, 'rader,', m.products.length, 'artiklar,', m.skipped, 'hoppades över');
            if (!m.usable) return toast('Hittade ingen kolumn för artikelnummer (t.ex. "itemnumber" eller "Artikelnummer").', { error: true });
            if (!m.products.length) return toast('Inga artiklar att importera.', { error: true });
            const ok = await confirmDialog({ title: `Importera ${m.products.length} artiklar?`,
              text: `${m.skipped ? m.skipped + ' rader utan artikelnummer hoppas över. ' : ''}${m.duplicates ? m.duplicates + ' dubbletter i filen slås ihop. ' : ''}Artiklar som redan finns (samma tillverkare och artikelnummer) uppdateras. Inget raderas.`, ok: 'Importera' });
            if (!ok) return;
            try { const r = await api.products.import(m.products); toast(`Klart: ${r.inserted} nya, ${r.updated} uppdaterade, ${r.skipped} hoppade över`); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); }
          },
          error: (e) => toast('Kunde inte läsa filen: ' + e.message, { error: true }),
        });
      });
    },
  };
}
