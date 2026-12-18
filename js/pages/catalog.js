// Katalog: the product catalogue. Search finds exactly what was typed first, then similar items, then "Menade du ...?".
// Every article can show a photo, what is in stock and where it is, the other numbers it goes by (tap a number to search it), similar
// numbers, the kits it is part of and what else is in a kit. Admins import the stock app's CSV here, or copy everything (photos and kits
// too) from the warehouse app with one button; the database function does the writing.
import { html, delegate, $, debounce } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { mapProductRows } from '../../modules/product-import.js';
import * as logger from '../logger.js';

export async function render(ctx) {
  const { api } = ctx;
  const mem = ctx.mem || { get: (k, d) => d, set() {} };
  const q0 = ctx.query.q || mem.get('q', '');          // a search made before opening something is still there when you come back
  const count = await api.products.count();

  const https = (u) => (/^https:\/\//i.test(u || '') ? u : '');
  // "A 123 / B-9 ; 55" -> ['A', '123', ...]: the other numbers an article goes by, each one tappable
  const numbersOf = (alt) => [...new Set(String(alt || '').split(/[\s,;/|]+/).map((x) => x.trim()).filter((x) => x.length >= 3))].slice(0, 12);
  const stockText = (n) => (n === null || n === undefined ? '' : n > 0 ? `${n} i lager` : 'slut i lager');
  const thumb = (u) => (https(u) ? html`<img src="${u}" alt="" loading="lazy" decoding="async" style="width:48px;height:48px;object-fit:cover;border-radius:8px;flex:none;background:var(--surface-2,#eee)">` : '');
  const row = (p, i) => html`<div data-act="open" data-i="${i}" style="cursor:pointer">${thumb(p.image_thumb_url)}<div class="grow"><b>${p.part_number}</b> <span>${p.name_sv || p.name_en}</span>
      <div class="muted">${[p.manufacturer, p.btk, p.name_sv && p.name_en && p.name_en !== p.name_sv ? p.name_en : '', p.alt_numbers, stockText(p.stock), p.location].filter(Boolean).join(' · ')}</div></div>${icon('next', 20)}</div>`;

  return {
    title: 'Katalog',
    html: html`<div class="stack">
      <div class="row wrap"><h1 class="grow">Katalog</h1><span class="muted">${count} artiklar</span>
        ${ctx.isAdmin ? html`<button class="btn" data-act="sync">${icon('upload', 18)} Hämta från lagret</button>` : ''}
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
        open: async (el) => { const p = shown[Number(el.dataset.i)]; if (p) await showArticle(p.id, p); },
        sync: async () => {
          if (!(await confirmDialog({ title: 'Hämta artiklar från lagerappen?', text: 'Artiklar, bilder, lagersaldo och kit kopieras hit. Inget ändras i lagerappen.', ok: 'Hämta' }))) return;
          toast('Hämtar från lagerappen - det kan ta en minut…');
          try {
            const c = await api.products.syncWarehouse({ check: true });
            const r = await api.products.syncWarehouse();
            toast(`Klart: ${r.inserted} nya, ${r.updated} uppdaterade, ${r.kits} kit, ${r.images} bilder (av ${c.items} artiklar).`);
            run();
          } catch (e) { toast(e.message, { error: true }); }
        },
      });

      // one article: photo(s), numbers (tap to search), kits, the same article under other numbers, numbers that look alike
      async function showArticle(id, fallback) {
        let d = null;
        try { d = await api.products.detail(id); } catch (e) { logger.error('Artikel:', e); }
        const p = d || fallback; if (!p) return;
        const imgs = (d && d.images || []).filter((i) => https(i.full));
        const kits = d && d.kits || []; const related = d && d.related || []; const similar = d && d.similar || [];
        const nums = numbersOf(p.alt_numbers);
        const mini = (x, i, kind) => html`<button class="chip" data-act="art" data-id="${x.id}" title="${x.name || ''}">${https(x.thumb) ? html`<img src="${x.thumb}" alt="" style="width:22px;height:22px;border-radius:5px;object-fit:cover;margin-right:6px;vertical-align:middle">` : ''}${x.part_number}${x.why && kind === 'rel' ? html` <span class="muted">(${x.why})</span>` : ''}</button>`;
        let next = null;
        await openDialog({
          body: html`<div class="row"><h2 class="grow">${p.part_number}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            ${imgs.length ? html`<div class="stack" style="gap:8px"><img id="bigimg" src="${imgs[0].full}" alt="${p.name_sv || p.name_en || p.part_number}" style="width:100%;max-height:260px;object-fit:contain;border-radius:10px;background:var(--surface-2,#eee)">
              ${imgs.length > 1 ? html`<div class="row wrap">${imgs.map((i) => html`<button class="icon-btn" data-act="img" data-src="${i.full}" aria-label="Visa bilden" style="width:52px;height:52px;padding:0"><img src="${https(i.thumb) || i.full}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:8px"></button>`)}</div>` : ''}</div>` : ''}
            <dl class="kv"><dt>Namn</dt><dd>${p.name_sv || '-'}</dd><dt>English</dt><dd>${p.name_en || '-'}</dd><dt>Tillverkare</dt><dd>${p.manufacturer || '-'}</dd>
              ${p.btk ? html`<dt>Lagernummer</dt><dd><button class="btn text" data-act="num" data-q="${p.btk}" style="padding:0;height:auto;min-height:0">${p.btk}</button></dd>` : ''}
              ${p.stock !== null && p.stock !== undefined ? html`<dt>Lagersaldo</dt><dd>${stockText(p.stock)}${p.location ? ' · hylla ' + p.location : ''}</dd>` : ''}
              ${p.comments ? html`<dt>Kommentar</dt><dd>${p.comments}</dd>` : ''}</dl>
            ${nums.length ? html`<div><h3>Andra nummer</h3><div class="row wrap" style="margin-top:6px">${nums.map((n) => html`<button class="chip" data-act="num" data-q="${n}">${n}</button>`)}</div><div class="muted">Tryck på ett nummer för att söka på det.</div></div>` : ''}
            ${related.length ? html`<div><h3>Samma artikel</h3><div class="row wrap" style="margin-top:6px">${related.map((x, i) => mini(x, i, 'rel'))}</div></div>` : ''}
            ${kits.length ? html`<div><h3>Ingår i kit</h3><div class="row wrap" style="margin-top:6px">${kits.map((k) => html`<button class="chip" data-act="kit" data-id="${k.id}" data-name="${k.name}">${k.name}${k.kitnumber ? ' (' + k.kitnumber + ')' : ''} · ${k.quantity} st av ${k.size} delar</button>`)}</div></div>` : ''}
            ${similar.length ? html`<div><h3>Liknande nummer</h3><div class="row wrap" style="margin-top:6px">${similar.map((x, i) => mini(x, i, 'sim'))}</div></div>` : ''}
            <div class="actions">${p.link ? html`<a class="btn" href="${p.link}" target="_blank" rel="noopener noreferrer">Öppna länk</a>` : ''}<button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera artikelnummer</button></div>`,
          on: {
            copy: async () => { try { await navigator.clipboard.writeText(p.part_number); toast('Kopierat'); } catch { toast(p.part_number); } },
            img: (el, e, c) => { const b = c.dlg.querySelector('#bigimg'); if (b && https(el.dataset.src)) b.src = el.dataset.src; },
            num: (el, e, c) => { next = { q: el.dataset.q }; c.close(); },
            art: (el, e, c) => { next = { id: el.dataset.id }; c.close(); },
            kit: (el, e, c) => { next = { kit: el.dataset.id, name: el.dataset.name }; c.close(); },
          },
        });
        if (!next) return;
        if (next.q) { input.value = next.q; mem.set('q', next.q); run(); window.scrollTo({ top: 0 }); }
        else if (next.id) await showArticle(next.id);
        else if (next.kit) await showKit(Number(next.kit), next.name, id);
      }

      // what is in a kit: tap a part to open it
      async function showKit(kitId, name, backId) {
        let rows = [];
        try { rows = await api.products.kit(kitId); } catch (e) { toast(e.message, { error: true }); return; }
        let next = null;
        await openDialog({
          body: html`<div class="row"><h2 class="grow">${name || 'Kit'}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            <div class="card flat"><div class="list">${rows.map((r) => html`<div data-act="art" data-id="${r.id || ''}" style="cursor:${r.id ? 'pointer' : 'default'}">${thumb(r.image_thumb_url)}<div class="grow"><b>${r.quantity} ×</b> ${r.part_number || r.btk} <span>${r.name_sv || r.name_en || ''}</span>
              <div class="muted">${[r.manufacturer, r.btk, stockText(r.stock)].filter(Boolean).join(' · ')}</div></div></div>`)}</div></div>
            ${rows.length ? '' : html`<div class="empty">Kitet har inga delar än.</div>`}
            <div class="actions"><button class="btn" data-act="back">Tillbaka</button></div>`,
          on: { art: (el, e, c) => { if (el.dataset.id) { next = { id: el.dataset.id }; c.close(); } }, back: (el, e, c) => { next = backId ? { id: backId } : null; c.close(); } },
        });
        if (next && next.id) await showArticle(next.id);
      }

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
