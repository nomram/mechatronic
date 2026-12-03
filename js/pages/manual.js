// Manual: the in-app viewer for a model's encrypted manual (#/manual/IC325). Staff can open any manual; people who are not logged
// in can open one only if an admin marked it public (the database decides - it simply will not hand out the key otherwise).
import { html, delegate, $, formField } from '../util.js';
import { icon, toast } from '../ui.js';
import { importKey, createReader, validateManifest, ManualError } from '../../modules/manual-crypto.js';
import { safeFileName } from '../../modules/csv.js';
import * as logger from '../logger.js';

const WHY = {
  key: 'Manualens nyckel är fel. Be en administratör lägga in den på nytt.',
  integrity: 'Manualen kunde inte verifieras (fel nyckel eller en ändrad fil).',
  manifest: 'Manualens innehållsförteckning är ogiltig.',
  network: 'Det går inte att hämta manualen just nu. Kontrollera anslutningen.',
};

export async function render(ctx) {
  const { api } = ctx;
  ctx.wide = true;
  const model = String(ctx.parts[1] || '').toUpperCase().slice(0, 30);
  const info = await api.manuals.get(model);
  if (!info) {
    return { title: 'Manual', html: html`<div class="empty stack"><h1>Manualen är inte tillgänglig</h1>
      <p>${ctx.isStaff ? 'Det finns ingen manual inlagd för den här modellen än. En administratör lägger in den under Admin > Modeller.' : 'Den här manualen kräver inloggning, eller finns inte.'}</p>
      <div>${ctx.isStaff ? html`<a class="btn" href="#/maskiner">Till maskinerna</a>` : html`<a class="btn primary" href="#/login">Logga in</a>`}</div></div>` };
  }

  return {
    title: `Manual ${info.name || model}`,
    html: html`<div class="pdf-shell">
      <div class="pdf-bar">
        <button class="icon-btn" data-act="back" aria-label="Tillbaka">${icon('back')}</button>
        <div class="grow"><b>${info.name || model}</b><div class="muted" id="status">Öppnar manualen…</div></div>
        <button class="icon-btn" data-act="search" aria-label="Sök i manualen" title="Sök">${icon('search')}</button>
        <button class="icon-btn" data-act="zout" aria-label="Zooma ut" title="Zooma ut"><b style="font-size:20px">−</b></button>
        <button class="icon-btn" data-act="zin" aria-label="Zooma in" title="Zooma in"><b style="font-size:20px">+</b></button>
        <button class="icon-btn" data-act="download" aria-label="Ladda ner PDF" title="Ladda ner hela PDF-filen">${icon('upload')}</button>
      </div>
      <div class="pdf-progress"><i id="bar" style="width:0%"></i></div>
      <div class="pdf-search hidden" id="sp">
        <form id="sf" class="row"><label class="field grow"><span class="sr">Sök i manualen</span><input type="search" name="q" placeholder="Sök text eller artikelnummer, t.ex. 714.842" autocomplete="off"></label><button class="btn primary" type="submit">Sök</button></form>
        <div class="muted" id="sinfo"></div><div class="list" id="hits"></div>
      </div>
      <div class="pdf-scroll" id="scroll" tabindex="0" aria-label="Manual"><div class="pdf-pages" id="pages"></div></div>
      <div class="pdf-foot"><span id="pg">Sida –</span>
        <label class="sr" for="gp">Gå till sida</label><input id="gp" type="number" min="1" inputmode="numeric" placeholder="Gå till sida" style="width:110px;min-height:36px;padding:4px 8px"></div>
      <button class="selchip hidden" id="chip" data-act="tocat"></button>
    </div>`,

    mount(root) {
      let viewer = null; let reader = null; let gone = false; let selText = '';
      const status = $('#status', root); const bar = $('#bar', root); const chip = $('#chip', root);
      // size the viewer to the space that is really left (banners, notches and the phone's bottom bar differ everywhere)
      const shell = $('.pdf-shell', root);
      const fit = () => {
        const nav = document.querySelector('.nav'); const mobile = matchMedia('(max-width: 860px)').matches;
        const reserve = mobile && nav ? nav.getBoundingClientRect().height + 4 : 24;
        const h = (window.visualViewport ? window.visualViewport.height : window.innerHeight) - shell.getBoundingClientRect().top - reserve;
        shell.style.height = Math.max(320, Math.floor(h)) + 'px';
      };
      fit(); window.addEventListener('resize', fit); if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);
      const say = (t) => { status.textContent = t; };
      const fail = (e) => {
        logger.error('Manualen kunde inte öppnas:', e && e.message);
        const code = e instanceof ManualError ? e.code : 'network';
        $('#scroll', root).innerHTML = `<div class="empty">${WHY[code] || 'Manualen kunde inte öppnas.'}</div>`; say('Fel');
      };

      (async () => {
        try {
          const url = new URL(`${info.path}/manifest.json`, document.baseURI);
          const res = await fetch(url, { cache: 'no-cache' });
          if (!res.ok) throw new ManualError('network', `HTTP ${res.status}`);
          const manifest = validateManifest(await res.json());
          reader = createReader({ manifest, key: await importKey(info.key), baseUrl: new URL(`${info.path}/`, document.baseURI).href });
          const { openViewer } = await import('../pdfview.js');
          viewer = await openViewer({
            scroll: $('#scroll', root), pages: $('#pages', root), reader,
            onStatus: (s) => {
              if (gone) return;
              if (s.error) { if (!s.page) fail(s.error); return; }
              const pct = Math.min(100, Math.round((reader.fetchedBytes / reader.bytes) * 100));
              bar.style.width = pct + '%'; bar.parentElement.classList.toggle('done', pct >= 100);
              say(pct >= 100 ? `${viewer ? viewer.numPages : ''} sidor - hela manualen är inläst` : `Läser in resten i bakgrunden… ${pct} %`);
            },
          });
          if (gone) { viewer.destroy(); return; }
          viewer.onPage((n, total) => { $('#pg', root).textContent = `Sida ${n} av ${total}`; });
          say(`${viewer.numPages} sidor`);
          const want = Number(ctx.query && ctx.query.p); if (Number.isInteger(want) && want > 1) setTimeout(() => viewer && viewer.goTo(want), 150);   // a citation link: #/manual/IC325?p=45
          logger.info('Manual öppnad:', info.model, viewer.numPages, 'sidor');
        } catch (e) { if (!gone) fail(e); }
      })();

      // a selection in the manual can be sent straight to the catalogue
      const onSel = () => {
        const s = window.getSelection(); const t = s ? String(s).replace(/\s+/g, ' ').trim() : '';
        const inside = s && s.anchorNode && $('#scroll', root).contains(s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentNode);
        if (inside && t.length >= 3 && t.length <= 40) { selText = t; chip.textContent = `Sök i katalogen: ${t}`; chip.classList.remove('hidden'); }
        else { selText = ''; chip.classList.add('hidden'); }
      };
      document.addEventListener('selectionchange', onSel);

      delegate(root, {
        back: () => { if (history.length > 1) history.back(); else ctx.go('#/'); },
        zin: () => viewer && viewer.zoom(viewer.getZoom() * 1.25),
        zout: () => viewer && viewer.zoom(viewer.getZoom() / 1.25),
        search: () => { const p = $('#sp', root); p.classList.toggle('hidden'); if (!p.classList.contains('hidden')) p.querySelector('input').focus(); },
        tocat: () => { if (selText) ctx.go(`#/katalog?q=${encodeURIComponent(selText)}`); },
        goto: (el) => { viewer && viewer.goTo(Number(el.dataset.p)); if (matchMedia('(max-width: 860px)').matches) $('#sp', root).classList.add('hidden'); },
        download: async () => {
          if (!reader) return;
          try {
            toast('Hämtar hela PDF-filen…', { ms: 2500 });
            const bytes = await reader.readAll((p) => say(`Hämtar för nedladdning… ${Math.round(p * 100)} %`));
            const a = document.createElement('a'); const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
            a.href = href; a.download = safeFileName(`${info.model}-manual.pdf`); a.style.display = 'none'; document.body.appendChild(a); a.click();
            setTimeout(() => { a.remove(); URL.revokeObjectURL(href); }, 5000);
            say(`${viewer ? viewer.numPages : ''} sidor - hela manualen är inläst`); toast('Nedladdning klar');
          } catch (e) { toast(WHY[e && e.code] || 'Nedladdningen misslyckades.', { error: true }); }
        },
      });
      $('#sf', root).addEventListener('submit', async (e) => {
        e.preventDefault(); if (!viewer) return;
        const q = formField(e.target).q; const hits = $('#hits', root); const info2 = $('#sinfo', root);
        hits.innerHTML = ''; info2.textContent = 'Söker…';
        const n = await viewer.search(q, (h) => {
          const a = document.createElement('a'); a.href = '#'; a.dataset.act = 'goto'; a.dataset.p = String(h.page);
          a.style.cssText = 'color:inherit;text-decoration:none;display:flex;gap:12px;padding:10px 4px;border-bottom:1px solid var(--border)';
          const b = document.createElement('b'); b.textContent = `s. ${h.page}`; b.style.minWidth = '48px';
          const s = document.createElement('span'); s.className = 'muted'; s.textContent = h.snippet;
          a.append(b, s); hits.appendChild(a);
        }, (done, total) => { info2.textContent = `Söker… sida ${done} av ${total}`; });
        info2.textContent = n ? `${n} träffar` : 'Inga träffar. Prova färre ord eller ett annat stavningssätt.';
      });
      $('#gp', root).addEventListener('keydown', (e) => { if (e.key === 'Enter' && viewer) { viewer.goTo(Number(e.target.value)); e.target.blur(); } });

      return () => {                                           // leaving the page: stop everything
        gone = true; document.removeEventListener('selectionchange', onSel);
        window.removeEventListener('resize', fit); if (window.visualViewport) window.visualViewport.removeEventListener('resize', fit);
        if (viewer) viewer.destroy();
      };
    },
  };
}
