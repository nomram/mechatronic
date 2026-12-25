// Katalog: the product catalogue. Search finds exactly what was typed first, then similar items, then "Menade du ...?".
// Every article can show a photo, what is in stock and where it is, the other numbers it goes by (tap a number to search it), similar
// numbers, the kits it is part of and what else is in a kit. Admins import the stock app's CSV here, or copy everything (photos and kits
// too) from the warehouse app with one button; the database function does the writing.
import { openImageViewer } from '../image-viewer.js';
import { html, delegate, $, debounce, esc } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { mapProductRows } from '../../modules/product-import.js';
import * as logger from '../logger.js';
import { add as basketAdd, setQty as basketSetQty, remove as basketRemove, units as basketUnits, toOrderLines, clampQty, MAX_QTY, MAX_LINES } from '../../modules/basket.js';
import { loadBasket, saveBasket } from '../basket.js';
import { sharedRagStore } from '../rag-store.js';
import { snippet } from '../../modules/rag.js';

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
      <div class="muted">${[p.manufacturer, p.btk, p.name_sv && p.name_en && p.name_en !== p.name_sv ? p.name_en : '', p.alt_numbers, stockText(p.stock), p.location].filter(Boolean).join(' · ')}</div></div><button class="icon-btn" data-act="addb" data-i="${i}" aria-label="Lägg i korg" title="Lägg i korg">${icon('basket', 20)}</button>${icon('next', 20)}</div>`;

  return {
    title: 'Delar',
    html: html`<div class="stack">
      <div class="row wrap"><h1 class="grow">Delar</h1><span class="muted">${count} artiklar</span>
        <button class="btn primary hidden" id="basketbtn" data-act="basket" type="button">${icon('basket', 18)} <span id="basketlabel">Korg</span></button>
      </div>
      ${ctx.isAdmin ? html`<div class="row wrap head-tools"><button class="btn sm" data-act="sync">${icon('upload', 16)} Hämta från lagret</button>
        <label class="btn sm" style="cursor:pointer">${icon('upload', 16)} Importera CSV<input id="csv" type="file" accept=".csv,text/csv" class="sr"></label></div>` : ''}
      <div class="search" style="max-width:none;margin:0"><span class="ico">${icon('search')}</span>
        <input id="q" type="search" placeholder="Artikelnummer eller namn - t.ex. 714.842 eller kolvtätning" value="${q0}" autocomplete="off" autofocus></div>
      <div class="muted small">Obs: antalet i lager kan vara felaktigt. Kontrollera på hyllan innan du lovar något.</div>
      <div id="filters" class="filters" aria-label="Filter och sortering"></div>
      <div id="syncbox" class="card stack hidden" role="status" aria-live="polite" style="gap:8px"></div>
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
      // ---- filters and sorting: they narrow a search, and with no search word they browse the whole catalogue (60 at a time)
      const f = { mf: '', loc: '', stock: '', img: false, machine: '', sort: '' };
      const fbox = $('#filters', root);
      let browsed = []; let browseTotal = 0;
      const drawFilters = (facets, models) => {
        const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
        const mfs = ((facets && facets.manufacturers) || []).filter((x) => !/^(none|several|null|okänd|-)?$/i.test(String((x && x.name) || x || '').trim())); const locs = (facets && facets.locations) || [];
        fbox.innerHTML = `
          <label><span>Tillverkare</span><select data-f="mf">${opt('', 'Alla', f.mf)}${mfs.map((m) => opt(m.name, `${m.name} (${m.n})`, f.mf)).join('')}</select></label>
          <label><span>Maskin</span><select data-f="machine">${opt('', 'Alla', f.machine)}${(models || []).map((m) => opt(m.code, m.code + (m.name && m.name !== m.code ? ' - ' + m.name : ''), f.machine)).join('')}</select></label>
          ${locs.length ? `<label><span>Lagerplats</span><select data-f="loc">${opt('', 'Alla', f.loc)}${locs.map((l) => opt(l.name, `${l.name} (${l.n})`, f.loc)).join('')}</select></label>` : ''}
          <label><span>Lager</span><select data-f="stock">${opt('', 'Alla', f.stock)}${opt('in', 'I lager', f.stock)}${opt('out', 'Slut i lager', f.stock)}</select></label>
          <label><span>Sortera</span><select data-f="sort">${opt('', 'Bäst träff / nummer', f.sort)}${opt('name', 'Namn', f.sort)}${opt('manufacturer', 'Tillverkare', f.sort)}${(locs.length ? opt('location', 'Lagerplats', f.sort) : '')}${opt('stock', 'Lagersaldo (mest först)', f.sort)}</select></label>
          <label class="check"><input type="checkbox" data-f="img" ${f.img ? 'checked' : ''}> Bara med bild</label>
          <button type="button" class="btn text" data-act="clearf" ${(f.mf || f.loc || f.stock || f.img || f.machine || f.sort) ? '' : 'hidden'}>Rensa filter</button>`;
      };
      drawFilters(null, null);
      Promise.all([api.products.facets().catch(() => null), api.models.list().catch(() => [])]).then(([fa, ms]) => drawFilters(fa, ms));
      fbox.addEventListener('change', (e) => {
        const k = e.target && e.target.dataset && e.target.dataset.f; if (!k) return;
        f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        const clear = fbox.querySelector('[data-act="clearf"]'); if (clear) clear.hidden = !(f.mf || f.loc || f.stock || f.img || f.machine || f.sort);
        run();
      });
      const hay = (p) => [p.part_number, p.name_sv, p.name_en, p.alt_numbers, p.manufacturer, p.btk].join(' ').toLowerCase();
      const pass = (p) => (!f.mf || p.manufacturer === f.mf) && (!f.loc || String(p.location || '').toUpperCase().startsWith(f.loc)) && (!f.stock || (f.stock === 'in' ? (p.stock || 0) > 0 : (p.stock || 0) <= 0))
        && (!f.img || p.image_thumb_url) && (!f.machine || hay(p).includes(f.machine.toLowerCase()));
      const nameOf = (p) => String(p.name_sv || p.name_en || '').toLowerCase();
      const sorter = { name: (a, b) => nameOf(a).localeCompare(nameOf(b)), manufacturer: (a, b) => String(a.manufacturer).localeCompare(b.manufacturer), location: (a, b) => String(a.location || '').localeCompare(b.location || ''), stock: (a, b) => (b.stock ?? -1) - (a.stock ?? -1) };
      const filtered = (r) => ({ ...r, exact: r.exact.filter(pass).sort(sorter[f.sort] || (() => 0)), similar: r.similar.filter(pass).sort(sorter[f.sort] || (() => 0)) });
      const showBrowse = (q) => {
        shown = browsed;
        out.innerHTML = browsed.length ? html`<div><h3>${browseTotal} artiklar${(f.mf || f.loc || f.stock || f.img || f.machine) ? ' med de här filtren' : ''}</h3>
            <div class="card" style="margin-top:8px"><div class="list">${browsed.map((p, i) => row(p, i))}</div></div>
            ${browsed.length < browseTotal ? html`<div style="text-align:center;margin-top:10px"><button class="btn" data-act="more">Visa fler (${browsed.length} av ${browseTotal})</button></div>` : ''}</div>`.__raw
          : html`<div class="empty">Inga artiklar matchar filtren.${f.machine ? html` Lagerappen har inget eget maskinfält, så "Maskin" söker efter ${f.machine} i artikelns nummer, namn och kommentar.` : ''}</div>`.__raw;
      };
      const loadBrowse = async (more) => {
        const rows = await api.products.browse({ manufacturer: f.mf, location: f.loc, stock: f.stock, image: f.img, text: f.machine, sort: f.sort || 'number', limit: 60, offset: more ? browsed.length : 0 });
        browsed = more ? browsed.concat(rows) : rows; browseTotal = rows.length ? Number(rows[0].total) : (more ? browseTotal : 0);
        showBrowse();
      };
      const run = async () => {
        const q = input.value.trim();
        try {
          if (!q) await loadBrowse(false);
          else show(filtered(await api.products.search(q)), q);
        } catch (e) { toast(e.message, { error: true }); }
      };
      input.addEventListener('input', debounce(() => { mem.set('q', input.value); run(); }, 180));
      run();

      delegate(root, {
        addb: async (el) => { const p = shown[Number(el.dataset.i)]; if (p) await addToBasket(p); },
        basket: () => openBasket(),
        dym: (el) => { input.value = el.dataset.q; run(); },
        more: async () => { try { await loadBrowse(true); } catch (e) { toast(e.message, { error: true }); } },
        clearf: () => { Object.assign(f, { mf: '', loc: '', stock: '', img: false, machine: '', sort: '' }); fbox.querySelectorAll('select').forEach((x) => { x.value = ''; }); const c = fbox.querySelector('[data-f="img"]'); if (c) c.checked = false; fbox.querySelector('[data-act="clearf"]').hidden = true; run(); },
        open: async (el) => { const p = shown[Number(el.dataset.i)]; if (p) await showArticle(p.id, p); },
        sync: async () => {
          if (!(await confirmDialog({ title: 'Hämta artiklar från lagerappen?', text: 'Artiklar, bilder, lagersaldo och kit kopieras hit. Inget ändras i lagerappen.', ok: 'Hämta' }))) return;
          const box = root.querySelector('#syncbox'); const btn = root.querySelector('[data-act="sync"]');
          const show = (title, line, pct, kind) => {
            box.classList.remove('hidden');
            box.innerHTML = `<div class="row"><b class="grow">${esc(title)}</b>${kind ? '' : '<span class="muted small">Stäng inte sidan</span>'}</div>
              ${pct === null ? '' : `<div class="qbar" style="flex:none;width:100%;height:8px"><i style="display:block;height:100%;width:${Math.max(2, Math.min(100, pct))}%;background:var(--primary)"></i></div>`}
              <div class="${kind === 'err' ? 'banner err' : 'muted'}">${esc(line)}</div>`;
          };
          if (btn) btn.disabled = true;
          const sum = { inserted: 0, updated: 0, kits: 0, images: 0 };
          let step = 'Loggar in hos lagerappen';
          try {
            show('Hämtar från lagerappen', 'Loggar in hos lagerappen och räknar artiklar…', 3);
            const c = await api.products.syncWarehouse({ stage: 'count' });
            step = 'Hämtar artiklar';
            let from = 0;
            for (let guard = 0; guard < 400; guard++) {
              const r = await api.products.syncWarehouse({ stage: 'items', from });
              sum.inserted += r.inserted || 0; sum.updated += r.updated || 0; sum.images += r.images || 0;
              from = r.next;
              show('Hämtar från lagerappen', `Artiklar: ${Math.min(from, c.items)} av ${c.items} · ${sum.inserted} nya, ${sum.updated} uppdaterade, ${sum.images} bilder`, 5 + (c.items ? 85 * Math.min(from, c.items) / c.items : 85));
              if (r.last) break;
            }
            step = 'Hämtar kit';
            show('Hämtar från lagerappen', 'Hämtar kit och vad de innehåller…', 94);
            const k = await api.products.syncWarehouse({ stage: 'kits' });
            sum.kits = k.kits || 0;
            show('Klart', `${sum.inserted} nya artiklar, ${sum.updated} uppdaterade, ${sum.images} bilder, ${sum.kits} kit (lagerappen har ${c.items} artiklar).`, 100, 'ok');
            toast('Klart: artiklarna är hämtade.');
            run();
          } catch (e) {
            logger.error('Hämtning från lagerappen:', e);
            show('Det gick inte att hämta', `Felade vid steget "${step}": ${e && e.message ? e.message : e}`, null, 'err');
          } finally { if (btn) btn.disabled = false; }
        },
      });

      // ---- the basket: pick articles, say how many, change or remove them, send them to the warehouse
      const uid = ctx.user && ctx.user.id;
      let basket = loadBasket(uid);
      const refreshBasketBtn = () => {
        const b = root.querySelector('#basketbtn'); if (!b) return;
        b.classList.toggle('hidden', basket.length === 0);
        const l = root.querySelector('#basketlabel'); if (l) l.textContent = `Korg (${basket.length} ${basket.length === 1 ? 'rad' : 'rader'}, ${basketUnits(basket)} st)`;
      };
      refreshBasketBtn();
      const nameOf2 = (p) => p.name_sv || p.name_en || p.name || '';
      async function askQty(p) {
        const have = (basket.find((x) => x.id === p.id) || {}).qty || 0;
        return openDialog({
          body: html`<h2>Lägg i korg</h2>
            <div><b>${p.part_number}</b> ${nameOf2(p)}</div>
            <div class="muted">${[p.manufacturer, p.btk, stockText(p.stock), p.location ? 'hylla ' + p.location : ''].filter(Boolean).join(' · ')}</div>
            <div class="banner">Obs: antalet i lager kan vara felaktigt.</div>
            <form class="stack" id="qf"><label class="field"><span>Hur många?</span>
              <div class="row"><button type="button" class="btn" data-act="dec" aria-label="Minska">−</button><input name="qty" type="number" inputmode="numeric" min="1" max="${MAX_QTY}" value="1" style="width:96px;text-align:center" autofocus><button type="button" class="btn" data-act="inc" aria-label="Öka">+</button></div></label>
              ${have ? html`<div class="muted">Redan i korgen: ${have} st. Antalet läggs till.</div>` : ''}
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Lägg i korg</button></div></form>`,
          on: {
            dec: (el, e, c) => { const i = c.dlg.querySelector('[name=qty]'); i.value = clampQty(Number(i.value) - 1); },
            inc: (el, e, c) => { const i = c.dlg.querySelector('[name=qty]'); i.value = clampQty(Number(i.value) + 1); },
          },
          onSubmit: (form, c) => { c.close(clampQty(form.elements.qty.value)); },
        });
      }
      async function addToBasket(p) {
        const qty = await askQty(p); if (!qty) return;
        const r = basketAdd(basket, { id: p.id, part_number: p.part_number, name: nameOf2(p), manufacturer: p.manufacturer, btk: p.btk }, qty);
        if (r.full) { toast(`Korgen är full (${MAX_LINES} rader). Skicka den eller ta bort något först.`, { error: true }); return; }
        basket = r.list; saveBasket(uid, basket); refreshBasketBtn();
        toast(`${qty} × ${p.part_number} ligger i korgen`);
      }
      async function openBasket() {
        let sending = false; let note = '';
        const view = () => html`<div class="row"><h2 class="grow">Korg</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
          <div class="banner">Obs: antalet i lager kan vara felaktigt. Lagerpersonalen kontrollerar när de plockar.</div>
          ${basket.length ? html`<div class="card flat"><div class="list">${basket.map((x) => html`<div style="align-items:center"><div class="grow"><b>${x.part_number}</b> ${x.name}
              <div class="muted">${[x.manufacturer, x.btk].filter(Boolean).join(' · ')}</div></div>
              <div class="row" style="gap:4px;flex:none"><button class="icon-btn" data-act="dec" data-id="${x.id}" aria-label="Minska antal">−</button>
                <input type="number" data-qty="1" data-id="${x.id}" value="${x.qty}" min="1" max="${MAX_QTY}" inputmode="numeric" style="width:64px;text-align:center" aria-label="Antal ${x.part_number}">
                <button class="icon-btn" data-act="inc" data-id="${x.id}" aria-label="Öka antal">+</button>
                <button class="icon-btn" data-act="del" data-id="${x.id}" aria-label="Ta bort ${x.part_number} ur korgen">${icon('trash', 18)}</button></div></div>`)}</div></div>
            <label class="field"><span>Meddelande till lagret (valfritt)</span><input id="bnote" maxlength="200" value="${note}" placeholder="t.ex. behövs till fredag"></label>`
            : html`<div class="empty">Korgen är tom.</div>`}
          <div class="actions"><button class="btn text" data-act="close">Till delarna</button>${basket.length ? html`<button class="btn" data-act="clear">Töm korgen</button><button class="btn primary" data-act="send" ${sending ? 'disabled' : ''}>${icon('basket', 18)} ${sending ? 'Skickar…' : `Skicka till lagret (${basket.length})`}</button>` : ''}</div>
          <p class="muted" style="margin:6px 0 0">Beställningen mejlas till lagret och du får ett SMS som bekräftar den (om ditt mobilnummer är sparat).</p>`;
        const draw = (dlg) => { if (dlg.isConnected) dlg.querySelector('.dlg').innerHTML = view().__raw; };
        const save = (dlg) => { saveBasket(uid, basket); refreshBasketBtn(); draw(dlg); };
        await openDialog({
          body: view(),
          on: {
            dec: (el, e, c) => { const x = basket.find((b) => b.id === el.dataset.id); if (x) { basket = basketSetQty(basket, x.id, x.qty - 1); save(c.dlg); } },
            inc: (el, e, c) => { const x = basket.find((b) => b.id === el.dataset.id); if (x) { basket = basketSetQty(basket, x.id, x.qty + 1); save(c.dlg); } },
            del: (el, e, c) => { basket = basketRemove(basket, el.dataset.id); save(c.dlg); },
            clear: async (el, e, c) => { if (!(await confirmDialog({ title: 'Töm korgen?', text: 'Alla rader tas bort.', ok: 'Töm', danger: true }))) return; basket = []; save(c.dlg); },
            send: async (el, e, c) => {
              if (sending || !basket.length) return;
              sending = true; draw(c.dlg);
              try {
                const r = await api.mail.orderParts(toOrderLines(basket), note);
                basket = []; saveBasket(uid, basket); refreshBasketBtn(); sending = false; c.close();
                toast(`Beställningen ${r.ref} är skickad till lagret${r.sms ? ' och en SMS-bekräftelse är på väg till dig' : ' (inget SMS: spara ditt mobilnummer för att få bekräftelse)'}.`, { ms: 6000 });
                return;
              } catch (err) { toast(err.message, { error: true }); }
              sending = false; draw(c.dlg);
            },
          },
          onOpen: (dlg) => {
            dlg.addEventListener('input', (e) => { if (e.target && e.target.id === 'bnote') note = e.target.value; });
            dlg.addEventListener('change', (e) => {
              const t = e.target; if (!t || !t.dataset || !t.dataset.qty) return;
              basket = basketSetQty(basket, t.dataset.id, t.value); save(dlg);
            });
          },
        });
      }

      // search the text of every manual for a word or number; each hit opens that page (the manual's own search opens with the same word)
      async function searchManuals(q, mans, out) {
        if (!out) return;
        if (q.length < 2) { out.innerHTML = '<div class="muted">Skriv minst två tecken.</div>'; return; }
        const rag = sharedRagStore(api); const codes = mans.map((m) => m.code);
        if (codes.some((c) => !rag.has(c))) out.innerHTML = '<div class="muted">Läser in manualerna… första gången kan det ta en stund.</div>';
        try {
          await rag.load(codes, (code, pr) => { if (out.isConnected) out.innerHTML = `<div class="muted">Läser in manualen ${esc(code)}… ${Math.round(pr * 100)} %</div>`; });
        } catch (e) { logger.error('Manualsökning:', e); }
        if (!out.isConnected) return;
        const ready = rag.available();
        if (!ready.length) { out.innerHTML = '<div class="muted">Manualernas text kunde inte läsas in (ingen sökbar text eller fel nyckel).</div>'; return; }
        const seen = new Set(); const hits = [];
        for (const r of rag.search(q, { k: 24 })) { const key = r.doc.model + ':' + r.doc.page; if (seen.has(key)) continue; seen.add(key); hits.push(r); if (hits.length >= 8) break; }
        const nameOfModel = (m) => (ready.find((x) => x.model === m) || {}).name || m;
        out.innerHTML = hits.length ? html`${hits.map((r) => html`<a href="#/manual/${r.doc.model}" class="art-hit" data-act="openman" data-href="#/manual/${encodeURIComponent(r.doc.model)}?p=${r.doc.page}&s=${encodeURIComponent(q)}"><b>${nameOfModel(r.doc.model)} · sida ${r.doc.page}</b><span class="muted">${snippet(r.doc.text, q, 200)}</span></a>`)}
          <div class="muted small">Sökte i ${ready.length} manual${ready.length === 1 ? '' : 'er'}. Tryck på en träff för att öppna sidan.</div>`.__raw
          : html`<div class="muted">Inga träffar på "${q}" i manualerna. Prova ett annat nummer eller ett kortare ord.</div>`.__raw;
      }

      // one article: photo(s), numbers (tap to search), kits, the same article under other numbers, numbers that look alike
      async function showArticle(id, fallback) {
        let d = null;
        try { d = await api.products.detail(id); } catch (e) { logger.error('Artikel:', e); }
        const p = d || fallback; if (!p) return;
        const imgs = (d && d.images || []).filter((i) => https(i.full));
        let shown = 0;                                          // which of the pictures is on show (the viewer opens on it)
        const kits = d && d.kits || []; const related = d && d.related || []; const similar = d && d.similar || [];
        const nums = numbersOf(p.alt_numbers);
        const mini = (x, i, kind) => html`<button class="chip" data-act="art" data-id="${x.id}" title="${x.name || ''}">${https(x.thumb) ? html`<img src="${x.thumb}" alt="" style="width:22px;height:22px;border-radius:5px;object-fit:cover;margin-right:6px;vertical-align:middle">` : ''}${x.part_number}${x.why && kind === 'rel' ? html` <span class="muted">(${x.why})</span>` : ''}</button>`;
        let next = null;
        const mans = (await api.models.list().catch(() => [])).filter((m) => m.manual_path);
        const sub = [p.manufacturer, p.btk].filter(Boolean);
        const nameSv = (p.name_sv || '').trim(); const nameEn = (p.name_en || '').trim();
        const title = nameSv || nameEn;
        const chips = (arr, fn) => html`<div class="row wrap" style="gap:8px">${arr.map(fn)}</div>`;
        await openDialog({
          wide: true,
          body: html`<div class="art stack">
            <div class="row" style="align-items:flex-start"><div class="grow"><h2 style="margin:0">${p.part_number}</h2>${title ? html`<div class="art-name">${title}</div>` : ''}
              ${nameSv && nameEn && nameEn.toLowerCase() !== nameSv.toLowerCase() ? html`<div class="muted">${nameEn}</div>` : ''}</div>
              <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            ${imgs.length ? html`<div class="stack" style="gap:8px"><div class="zoomable"><img id="bigimg" data-act="zoomimg" tabindex="0" role="button" title="Förstora" aria-label="Förstora bilden" src="${imgs[0].full}" alt="${title || p.part_number}" style="width:100%;max-height:260px;object-fit:contain;border-radius:10px;background:var(--surface-2,#eee);cursor:zoom-in"><button type="button" class="zoom-hint" data-act="zoomimg" aria-label="Förstora bilden">${icon('zoomin', 18)}${imgs.length > 1 ? html`<span>${imgs.length} bilder</span>` : ''}</button></div>
              ${imgs.length > 1 ? html`<div class="row wrap">${imgs.map((i, n) => html`<button class="icon-btn" data-act="img" data-i="${n}" data-src="${i.full}" aria-label="Visa bilden" style="width:52px;height:52px;padding:0"><img src="${https(i.thumb) || i.full}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:8px"></button>`)}</div>` : ''}</div>` : ''}
            ${(p.manufacturer || p.btk || (p.stock !== null && p.stock !== undefined) || p.location || p.comments) ? html`<dl class="kv" style="margin:0">
              ${p.manufacturer ? html`<dt>Tillverkare</dt><dd>${p.manufacturer}</dd>` : ''}
              ${p.btk ? html`<dt>Lagernummer</dt><dd><button class="btn text" data-act="num" data-q="${p.btk}" style="padding:0;height:auto;min-height:0">${p.btk}</button></dd>` : ''}
              ${p.stock !== null && p.stock !== undefined ? html`<dt>Lagersaldo</dt><dd>${stockText(p.stock)} <span class="muted">(kan vara felaktigt)</span></dd>` : ''}
              ${p.location ? html`<dt>Hylla</dt><dd>${p.location}</dd>` : ''}
              ${p.comments ? html`<dt>Kommentar</dt><dd>${p.comments}</dd>` : ''}</dl>` : ''}
            ${nums.length ? html`<div class="art-sec tight"><h3>Andra nummer</h3>${chips(nums, (n) => html`<button class="chip" data-act="num" data-q="${n}">${n}</button>`)}<div class="muted small">Tryck på ett nummer för att söka på det.</div></div>` : ''}
            ${kits.length ? html`<div class="art-sec tight"><h3>Ingår i kit</h3>${chips(kits, (k) => html`<button class="chip" data-act="kit" data-id="${k.id}" data-name="${k.name}">${k.name}${k.kitnumber ? ' (' + k.kitnumber + ')' : ''} · ${k.quantity} st av ${k.size} delar</button>`)}</div>` : ''}
            ${(related.length || similar.length) ? html`<div class="art-sec apart stack" style="gap:14px">
              ${related.length ? html`<div><h3>Finns även som</h3>${chips(related, (x, i) => mini(x, i, 'rel'))}</div>` : ''}
              ${similar.length ? html`<div><h3>Liknande nummer</h3>${chips(similar, (x, i) => mini(x, i, 'sim'))}</div>` : ''}</div>` : ''}
            <div class="art-sec apart stack" style="gap:8px"><h3>Sök i manualerna</h3>
              ${mans.length ? html`<form id="msf" class="row" style="gap:8px"><label class="field grow" style="margin:0"><span class="sr">Sök i manualerna</span><input name="q" type="search" value="${p.part_number}" maxlength="80" autocomplete="off"></label><button class="btn primary" type="submit">${icon('search', 18)} Sök</button></form>
                <div class="row wrap" style="gap:6px"><span class="muted small">Sök på:</span><button type="button" class="chip" data-act="mfill" data-q="${p.part_number}">${p.part_number}</button>${title ? html`<button type="button" class="chip" data-act="mfill" data-q="${title}">${title}</button>` : ''}${nums.slice(0, 3).map((n) => html`<button type="button" class="chip" data-act="mfill" data-q="${n}">${n}</button>`)}</div>
                <div id="mres" class="stack" style="gap:6px" role="status" aria-live="polite"></div>`
                : html`<div class="muted">Inga manualer med sökbar text är inlagda än.</div>`}</div>
            <div class="actions">${p.link && ctx.isAdmin ? html`<a class="btn" href="${p.link}" target="_blank" rel="noopener noreferrer">Öppna länk</a>` : ''}<button class="btn" data-act="askart">${icon('spark', 18)} Fråga om den</button><button class="btn" data-act="copy">${icon('copy', 18)} Kopiera artikelnummer</button><button class="btn primary" data-act="tobasket">${icon('basket', 18)} Lägg i korg</button></div></div>`,
          on: {
            tobasket: (el, e, c) => { next = { basket: true }; c.close(); },
            askart: (el, e, c) => { next = { href: `#/assistent?del=${encodeURIComponent(p.part_number)}` }; c.close(); },
            copy: async () => { try { await navigator.clipboard.writeText(p.part_number); toast('Kopierat'); } catch { toast(p.part_number); } },
            img: (el, e, c) => { const b = c.dlg.querySelector('#bigimg'); if (b && https(el.dataset.src)) { b.src = el.dataset.src; shown = Number(el.dataset.i) || 0; } },
            zoomimg: () => { openImageViewer({ items: imgs.map((x) => ({ src: x.full, thumb: https(x.thumb) || x.full, alt: title || p.part_number })), index: shown, title: `${p.part_number}${title ? ' · ' + title : ''}` }); },
            num: (el, e, c) => { next = { q: el.dataset.q }; c.close(); },
            art: (el, e, c) => { next = { id: el.dataset.id }; c.close(); },
            kit: (el, e, c) => { next = { kit: el.dataset.id, name: el.dataset.name }; c.close(); },
            mfill: (el, e, c) => { const f = c.dlg.querySelector('#msf'); if (f) { f.elements.q.value = el.dataset.q; f.requestSubmit(); } },
            openman: (el, e, c) => { next = { href: el.dataset.href }; c.close(); },
          },
          onSubmit: async (form, c) => { if (form.id === 'msf') await searchManuals(String(form.elements.q.value || '').trim(), mans, c.dlg.querySelector('#mres')); },
        });
        if (!next) return;
        if (next.basket) { await addToBasket({ ...p, id: p.id || id }); return; }
        if (next.href) { ctx.go(next.href); return; }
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
