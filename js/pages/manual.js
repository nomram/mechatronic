// Manual: the in-app reader for a model's encrypted manual (#/manual/IC325, optionally ?p=45). Staff can open any manual; people who are
// not logged in can open one only if an admin marked it public (the database simply will not hand out the key otherwise).
//
// Reading: previous / next / first / last, jump history (back / forward), page field, zoom, fit width / fit page, rotate one page or all,
// night mode, focus mode, the manual's table of contents, search, selecting text to search the catalogue, and a download of the exact
// original PDF. Signed-in staff can also annotate (pen, highlighter, notes, eraser) - saved in a personal library in this browser only.
import { html, delegate, $, formField, fitHeight, downloadText } from '../util.js';
import { icon, toast, openDialog } from '../ui.js';
import { importKey, createReader, validateManifest, ManualError } from '../../modules/manual-crypto.js';
import { createBlockStore } from '../../modules/block-store.js';
import { safeFileName } from '../../modules/csv.js';
import * as logger from '../logger.js';

const WHY = {
  key: 'Manualens nyckel är fel. Be en administratör lägga in den på nytt.',
  integrity: 'Manualen kunde inte verifieras (fel nyckel eller en ändrad fil).',
  manifest: 'Manualens innehållsförteckning är ogiltig.',
  network: 'Det går inte att hämta manualen just nu. Kontrollera anslutningen.',
};
const TOOLS = [['hand', 'pan', 'Bläddra'], ['pen', 'edit', 'Penna'], ['highlight', 'highlighter', 'Överstrykning'], ['note', 'note', 'Anteckning'], ['erase', 'eraser', 'Sudd']];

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
  const canAnnotate = !!(ctx.user && ctx.isStaff);
  // a light copy (pictures scaled down) opens fast; manuals/hq.json lists the folders that also have the original next to it (<folder>-HQ, same key)
  const hqList = await fetch(new URL('manuals/hq.json', document.baseURI)).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const hasHq = Array.isArray(hqList) && hqList.includes(String(info.path).replace(/^manuals\//, ''));
  const wantHq = hasHq && String(ctx.query && ctx.query.hq) === '1';
  const path = wantHq ? `${info.path}-HQ` : info.path;

  return {
    title: `Manual ${info.name || model}`,
    html: html`<div class="pdf-shell" id="shell">
      <div class="pdf-bar">
        <button class="icon-btn" data-act="back" aria-label="Tillbaka" title="Tillbaka">${icon('back')}</button>
        <div class="grow" style="min-width:0"><b class="ell">${info.name || model}</b><div class="muted ell" id="status">Öppnar manualen…</div></div>
        <button class="icon-btn" data-act="toc" aria-label="Innehåll" title="Innehållsförteckning">${icon('list')}</button>
        <button class="icon-btn" data-act="search" aria-label="Sök i manualen" title="Sök (/)">${icon('search')}</button>
        ${ctx.isStaff ? html`<button class="icon-btn" data-act="askpage" aria-label="Fråga assistenten om sidan" title="Fråga assistenten om sidan">${icon('spark')}</button>` : ''}
        ${canAnnotate ? html`<button class="icon-btn" data-act="annot" id="annbtn" aria-label="Anteckna" aria-pressed="false" title="Anteckna">${icon('edit')}</button>` : ''}
        <button class="icon-btn" data-act="split" id="splitbtn" aria-label="Dela vyn" aria-pressed="false" title="Dela vyn: samma dokument på två ställen (S)">${icon('split')}</button>
        <button class="icon-btn" data-act="focus" aria-label="Helskärm" title="Helskärm (F)">${icon('expand')}</button>
        <button class="icon-btn" data-act="more" aria-label="Fler val" title="Fler val">${icon('more')}</button>
      </div>
      <div class="pdf-progress"><i id="bar" style="width:0%"></i></div>
      ${canAnnotate ? html`<div class="ann-bar hidden" id="annbar" role="toolbar" aria-label="Anteckningsverktyg">
        ${TOOLS.map(([k, ic, label]) => html`<button class="icon-btn" data-act="tool" data-t="${k}" aria-label="${label}" title="${label}" aria-pressed="${k === 'hand'}">${icon(ic)}</button>`)}
        <span class="ann-colors">${['#fdd835', '#ef5350', '#42a5f5', '#66bb6a', '#202124'].map((c) => html`<button class="ann-dot" data-act="color" data-c="${c}" style="background:${c}" aria-label="Färg ${c}" aria-pressed="false"></button>`)}</span>
        <button class="icon-btn" data-act="undo" id="undo" aria-label="Ångra" title="Ångra">${icon('undo')}</button>
        <button class="icon-btn" data-act="redo" id="redo" aria-label="Gör om" title="Gör om">${icon('redo')}</button>
        <button class="icon-btn" data-act="clearpage" aria-label="Rensa sidan" title="Ta bort anteckningar på sidan">${icon('close')}</button>
        <span class="muted grow ell" id="annstate" style="text-align:right"></span></div>` : ''}
      <div class="pdf-search hidden" id="sp">
        <form id="sf" class="row"><label class="field grow"><span class="sr">Sök i manualen</span><input type="search" name="q" placeholder="Sök text eller artikelnummer, t.ex. 714.842" autocomplete="off"></label><button class="btn primary" type="submit">Sök</button></form>
        <div class="muted" id="sinfo"></div><div class="list" id="hits"></div>
      </div>
      <div class="pdf-panes" id="panes"><div class="pdf-scroll" id="scroll" tabindex="0" aria-label="Manual"><div class="pdf-pages" id="pages"></div></div></div>
      <div class="pdf-nav" role="toolbar" aria-label="Sidnavigering">
        <button class="icon-btn" data-act="first" aria-label="Första sidan" title="Första sidan (Home)">${icon('first')}</button>
        <button class="icon-btn" data-act="prev" aria-label="Föregående sida" title="Föregående sida (←)">${icon('prev')}</button>
        <label class="pg"><span class="sr">Sida</span><input id="gp" type="number" min="1" inputmode="numeric" value="1" aria-label="Sidnummer"><span id="pt">/ –</span></label>
        <button class="icon-btn" data-act="next" aria-label="Nästa sida" title="Nästa sida (→)">${icon('next')}</button>
        <button class="icon-btn" data-act="last" aria-label="Sista sidan" title="Sista sidan (End)">${icon('last')}</button>
        <span class="sep"></span>
        <button class="icon-btn" data-act="jback" id="jb" aria-label="Tillbaka dit du var" title="Tillbaka dit du var (B)" disabled>${icon('undo')}</button>
        <button class="icon-btn" data-act="jfwd" id="jf" aria-label="Framåt" title="Framåt" disabled>${icon('redo')}</button>
        <span class="sep"></span>
        <button class="icon-btn" data-act="zout" aria-label="Zooma ut" title="Zooma ut (−)"><b style="font-size:20px">−</b></button>
        <button class="zl" data-act="fitw" id="zl" aria-label="Anpassa bredd" title="Anpassa bredd">100%</button>
        <button class="icon-btn" data-act="zin" aria-label="Zooma in" title="Zooma in (+)"><b style="font-size:20px">+</b></button>
      </div>
      <button class="selchip hidden" id="chip" data-act="tocat"></button>
      <button class="icon-btn pdf-exit hidden" id="exitfocus" data-act="focus" aria-label="Lämna fokusläge" title="Lämna fokusläge">${icon('close')}</button>
    </div>`,

    mount(root) {
      let viewer = null; let viewerA = null; let viewerB = null; let splitMode = 'off'; let syncing = false; let reader = null; let gone = false; let selText = ''; let annot = null; let focus = false; let annotOn = false;
      let stopAnnState = () => {};
      const shell = $('#shell', root); const status = $('#status', root); const bar = $('#bar', root); const chip = $('#chip', root);
      const say = (t) => { status.textContent = t; };
      const stopFit = fitHeight(shell, { minHeight: 320, extra: 0 });
      const fail = (e) => {
        logger.error('Manualen kunde inte öppnas:', e && e.message);
        const code = e instanceof ManualError ? e.code : 'network';
        $('#scroll', root).innerHTML = `<div class="empty">${WHY[code] || 'Manualen kunde inte öppnas.'}</div>`; say('Fel');
      };
      // the controls (page field, zoom, jump, keys) always act on the ACTIVE viewer: the one you touched last
      const refreshUi = () => {
        if (!viewer) return; const g = $('#gp', root);
        if (document.activeElement !== g) g.value = String(viewer.current); $('#pt', root).textContent = `/ ${viewer.numPages}`; g.max = String(viewer.numPages);
        $('#zl', root).textContent = `${Math.round(viewer.getZoom() * 100)}%`; syncJump();
      };
      const bindUi = (v) => {
        v.onPage((n) => {
          if (v === viewer) refreshUi();
          if (splitMode === 'spread' && viewerB && !syncing) {                      // two pages side by side: the other pane follows
            const other = v === viewerA ? viewerB : viewerA; syncing = true; other.goTo(v === viewerA ? n + 1 : Math.max(1, n - 1)); setTimeout(() => { syncing = false; }, 120);
          }
        });
        v.onZoom(() => { if (v === viewer) refreshUi(); });
      };
      function setActive(v) {
        if (!v || v === viewer) return; viewer = v;
        $('#scroll', root).classList.toggle('active-pane', v === viewerA); const s2 = $('#scroll2', root); if (s2) s2.classList.toggle('active-pane', v === viewerB);
        refreshUi();
      }
      // split view: the same document twice, each with its own place, zoom and rotation ('split'), or two pages side by side that turn together ('spread')
      async function setSplit(mode) {
        if (!viewerA || mode === splitMode) return;
        const panes = $('#panes', root);
        if (mode === 'off') {
          splitMode = 'off'; setActive(viewerA);
          if (viewerB) { viewerB.destroy(); viewerB = null; } const s2 = $('#scroll2', root); if (s2) s2.remove();
          panes.classList.remove('split'); $('#scroll', root).classList.remove('active-pane');
        } else {
          if (!viewerB) {
            panes.classList.add('split');
            const s2 = document.createElement('div'); s2.className = 'pdf-scroll'; s2.id = 'scroll2'; s2.tabIndex = 0; s2.setAttribute('aria-label', 'Manual, andra vyn');
            const p2 = document.createElement('div'); p2.className = 'pdf-pages'; p2.id = 'pages2'; s2.appendChild(p2); panes.appendChild(s2);
            window.dispatchEvent(new Event('resize'));
            try {
              const { openViewer } = await import('../pdfview.js');
              const start = viewerA.current;
              viewerB = await openViewer({ scroll: s2, pages: p2, reader, rotationKey: `mp_rot_${info.model}_${reader.manifest.sha256.slice(0, 8)}`, onStatus: () => {} });
              if (gone) { viewerB.destroy(); return; }
              s2.addEventListener('pointerdown', () => setActive(viewerB)); s2.addEventListener('focusin', () => setActive(viewerB));
              bindUi(viewerB); splitMode = mode; viewerB.goTo(mode === 'spread' ? Math.min(viewerB.numPages, start + 1) : start);
            } catch (e) { logger.warn('Den andra vyn kunde inte öppnas:', e && e.message); toast('Den andra vyn kunde inte öppnas.', { error: true }); s2.remove(); panes.classList.remove('split'); viewerB = null; return; }
          }
          splitMode = mode; setActive(viewerA); $('#scroll', root).classList.add('active-pane');
          if (mode === 'spread') { syncing = true; viewerB.goTo(Math.min(viewerB.numPages, viewerA.current + 1)); setTimeout(() => { syncing = false; }, 120); }
        }
        const b = $('#splitbtn', root); if (b) b.setAttribute('aria-pressed', String(splitMode !== 'off'));
        setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
      }
      const syncJump = () => { if (!viewer) return; $('#jb', root).disabled = !viewer.canBack(); $('#jf', root).disabled = !viewer.canForward(); };

      // a reader for a folder (the light copy or the HQ original: same key, different files)
      async function readerFor(p) {
        const res = await fetch(new URL(`${p}/manifest.json`, document.baseURI), { cache: 'no-cache' });
        if (!res.ok) throw new ManualError('network', `HTTP ${res.status}`);
        const manifest = validateManifest(await res.json());
        return { manifest, reader: createReader({ manifest, key: await importKey(info.key), baseUrl: new URL(`${p}/`, document.baseURI).href, store: createBlockStore() }) };
      }

      (async () => {
        try {
          const made = await readerFor(path); const manifest = made.manifest; reader = made.reader;
          const { openViewer } = await import('../pdfview.js');
          viewer = await openViewer({
            scroll: $('#scroll', root), pages: $('#pages', root), reader, rotationKey: `mp_rot_${info.model}_${manifest.sha256.slice(0, 8)}`,
            onStatus: (s) => {
              if (gone) return;
              if (s.error) { if (!s.page) fail(s.error); return; }
              const pct = Math.min(100, Math.round((reader.fetchedBytes / reader.bytes) * 100));
              bar.style.width = pct + '%'; bar.parentElement.classList.toggle('done', pct >= 100);
              say(pct >= 100 ? `${viewer ? viewer.numPages : ''} sidor - hela manualen är inläst` : `Läser in resten i bakgrunden… ${pct} %`);
            },
          });
          if (gone) { viewer.destroy(); return; }
          viewerA = viewer; bindUi(viewerA); $('#scroll', root).addEventListener('pointerdown', () => setActive(viewerA)); $('#scroll', root).addEventListener('focusin', () => setActive(viewerA));
          say(`${viewer.numPages} sidor`);
          logger.info('Manual öppnad:', info.model, viewer.numPages, 'sidor');
          const term = String((ctx.query && ctx.query.s) || '').slice(0, 80);          // from the catalogue: #/manual/IC325?p=45&s=714.850
          if (term) setTimeout(() => { const sp = $('#sp', root); const f = $('#sf', root); if (!sp || !f || !viewer) return; sp.classList.remove('hidden'); f.elements.q.value = term; window.dispatchEvent(new Event('resize')); f.requestSubmit(); }, 600);
          const want = Number(ctx.query && ctx.query.p); if (Number.isInteger(want) && want > 1) setTimeout(() => viewer && viewer.goTo(want), 150);   // a citation link: #/manual/IC325?p=45

          if (canAnnotate) {
            try {
              const [{ openLibrary }, { createAnnotator }] = await Promise.all([import('../annot-store.js'), import('../annotate.js')]);
              const library = await openLibrary(ctx.user.id);
              annot = await createAnnotator({ viewer, library, model: info.model, sha: manifest.sha256, name: manifest.name || info.name });
              stopAnnState = annot.onState((s) => {
                $('#undo', root).disabled = !s.canUndo; $('#redo', root).disabled = !s.canRedo;
                $('#annstate', root).textContent = s.failed ? 'Kunde inte spara' : s.saving || s.dirty ? 'Sparar…' : s.total ? `${s.total} anteckn. · ${s.persistent ? 'sparat här' : 'bara denna session'}` : 'Sparas bara i din webbläsare';
                root.querySelectorAll('[data-act="tool"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === s.tool)));
                root.querySelectorAll('[data-act="color"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === s.color)));
              });
            } catch (e) { logger.warn('Anteckningar kunde inte startas:', e && e.message); const b = $('#annbtn', root); if (b) b.classList.add('hidden'); }
          }
        } catch (e) { if (!gone) fail(e); }
      })();

      // a selection in the manual can be sent straight to the catalogue
      const onSel = () => {
        const s = window.getSelection(); const t = s ? String(s).replace(/\s+/g, ' ').trim() : '';
        const inside = s && s.anchorNode && $('#scroll', root).contains(s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentNode);
        if (inside && t.length >= 3 && t.length <= 40) { selText = t; chip.textContent = `Sök bland delar: ${t}`; chip.classList.remove('hidden'); }
        else { selText = ''; chip.classList.add('hidden'); }
      };
      document.addEventListener('selectionchange', onSel);
      const onFs = () => { if (!document.fullscreenElement && focus) setFocus(false); };       // Esc in full screen
      document.addEventListener('fullscreenchange', onFs);

      // focus mode: the reader covers the whole screen (CSS does the sizing); a small button or Esc leaves it
      const setFocus = (on) => {
        if (on === focus) return;
        try { if (on && shell.requestFullscreen) shell.requestFullscreen().catch(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch { /* the covering layout is enough */ }
        focus = on; shell.classList.toggle('focus', on); $('#exitfocus', root).classList.toggle('hidden', !on); document.body.classList.toggle('pdf-focus', on); setTimeout(() => window.dispatchEvent(new Event('resize')), 50); };
      const setAnnot = (on) => {
        annotOn = on && !!annot; $('#annbar', root).classList.toggle('hidden', !annotOn);
        const b = $('#annbtn', root); if (b) b.setAttribute('aria-pressed', String(annotOn));
        if (annot) annot.setTool(annotOn ? 'pen' : 'hand'); window.dispatchEvent(new Event('resize'));
      };

      async function download() {
        if (!reader) return;
        try {
          toast('Hämtar hela PDF-filen…', { ms: 2500 });
          const source = hasHq && !wantHq ? (await readerFor(`${info.path}-HQ`)).reader : reader;          // the light copy is not the original: download the original
          const bytes = await source.readAll((p) => say(`Hämtar för nedladdning… ${Math.round(p * 100)} %`));
          const a = document.createElement('a'); const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
          a.href = href; a.download = safeFileName(`${info.model}-manual.pdf`); a.style.display = 'none'; document.body.appendChild(a); a.click();
          setTimeout(() => { a.remove(); URL.revokeObjectURL(href); }, 5000);
          say(`${viewer ? viewer.numPages : ''} sidor - hela manualen är inläst`); toast('Nedladdning klar');
        } catch (e) { toast(WHY[e && e.code] || 'Nedladdningen misslyckades.', { error: true }); }
      }

      async function showToc() {
        if (!viewer) return;
        const items = await viewer.outline();
        const flat = []; const walk = (l) => l.forEach((i) => { flat.push(i); walk(i.items); }); walk(items);
        await openDialog({
          wide: true,
          body: html`<div class="row"><h2 class="grow">Innehåll</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            ${flat.length ? html`<div class="list toc">${flat.map((i, k) => html`<a href="#" data-act="go" data-k="${k}" style="padding-left:${4 + i.depth * 16}px;color:inherit;text-decoration:none"><span class="grow">${i.title || '(utan rubrik)'}</span>${icon('next', 18)}</a>`)}</div>`
              : html`<p class="muted">Den här manualen har ingen egen innehållsförteckning. Använd sökningen eller sidfältet.</p>`}`,
          on: { go: async (el, e, c) => { const n = await flat[Number(el.dataset.k)].go(); c.close(); if (n) viewer.goTo(n); else toast('Den rubriken pekar inte på någon sida.', { error: true }); } },
        });
      }

      async function showMore() {
        const rot = viewer ? viewer.getRotation(viewer.current) : 0;
        const mbOf = (n) => `${(n / 1048576).toFixed(1).replace('.', ',')} MB`;
        let otherMb = '';
        if (hasHq) { try { const m = await (await fetch(new URL(`${wantHq ? info.path : info.path + '-HQ'}/manifest.json`, document.baseURI))).json(); otherMb = mbOf(m.bytes); } catch { /* the size is only a hint */ } }
        await openDialog({
          body: html`<div class="row"><h2 class="grow">Visa och verktyg</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            <div class="stack" style="gap:8px">
              <div class="row wrap"><button class="btn grow" data-act="m-rot">${icon('rotate', 18)} Rotera sidan ${viewer ? viewer.current : ''}${rot ? ` (${rot}°)` : ''}</button><button class="btn grow" data-act="m-rotall">${icon('rotate', 18)} Rotera alla</button></div>
              <div class="row wrap"><button class="btn grow" data-act="m-fitw">Anpassa bredd</button><button class="btn grow" data-act="m-fitp">Anpassa sida</button></div>
              <div class="row wrap"><button class="btn grow" data-act="m-night">${icon('moon', 18)} Nattläge: ${viewer && viewer.isNight() ? 'på' : 'av'}</button><button class="btn grow" data-act="m-focus">${icon('expand', 18)} Helskärm</button></div>
              <div class="row wrap"><button class="btn grow" data-act="m-split">${icon('split', 18)} Dela vyn: ${splitMode === 'split' ? 'på' : 'av'}</button><button class="btn grow" data-act="m-spread">Två sidor bredvid varandra: ${splitMode === 'spread' ? 'på' : 'av'}</button></div>
              ${hasHq ? html`<button class="btn block" data-act="m-hq">${wantHq ? `Byt till den lätta versionen (snabbare${otherMb ? ', ' + otherMb : ''})` : `Visa originalet i full kvalitet (HQ${otherMb ? ', ' + otherMb : ''})`}</button>
                <p class="muted" style="margin:0">Du ser just nu ${wantHq ? 'originalet' : 'den lätta versionen: bilderna är mindre så att den öppnas snabbare'}${reader ? ` (${mbOf(reader.bytes)})` : ''}.</p>` : ''}
              <button class="btn block" data-act="m-dl">${icon('download', 18)} Ladda ner hela PDF-filen</button>
              ${canAnnotate ? html`<a class="btn block" href="#/anteckningar">${icon('note', 18)} Mina anteckningar</a>` : ''}
              <p class="muted" style="margin:4px 0 0">Tangenter: ← → sida · Home/End · + − zoom · R rotera · N natt · F helskärm · S dela vyn · B tillbaka · / sök</p>
            </div>`,
          on: {
            'm-rot': (el, e, c) => { c.close(); viewer && viewer.rotate(viewer.current, 90); },
            'm-rotall': (el, e, c) => { c.close(); viewer && viewer.rotateAll(90); },
            'm-fitw': (el, e, c) => { c.close(); viewer && viewer.fitWidth(); },
            'm-fitp': (el, e, c) => { c.close(); viewer && viewer.fitPage(); },
            'm-night': (el, e, c) => { c.close(); viewer && viewer.setNight(!viewer.isNight()); },
            'm-focus': (el, e, c) => { c.close(); setFocus(true); },
            'm-split': (el, e, c) => { c.close(); setSplit(splitMode === 'split' ? 'off' : 'split'); },
            'm-spread': (el, e, c) => { c.close(); setSplit(splitMode === 'spread' ? 'off' : 'spread'); },
            'm-hq': (el, e, c) => { c.close(); ctx.go(`#/manual/${encodeURIComponent(info.model)}?${wantHq ? '' : 'hq=1&'}p=${viewer ? viewer.current : 1}`); },
            'm-dl': (el, e, c) => { c.close(); download(); },
          },
        });
      }

      delegate(root, {
        back: () => { if (history.length > 1) history.back(); else ctx.go('#/'); },
        toc: () => showToc(), more: () => showMore(), focus: () => setFocus(!focus), split: () => setSplit(splitMode === 'off' ? 'split' : 'off'),
        zin: () => viewer && viewer.zoom(viewer.getZoom() * 1.25), zout: () => viewer && viewer.zoom(viewer.getZoom() / 1.25), fitw: () => viewer && viewer.fitWidth(),
        first: () => viewer && viewer.first(), last: () => viewer && viewer.last(), prev: () => viewer && viewer.prev(), next: () => viewer && viewer.next(),
        jback: () => { if (viewer) { viewer.back(); syncJump(); } }, jfwd: () => { if (viewer) { viewer.forward(); syncJump(); } },
        search: () => { const p = $('#sp', root); p.classList.toggle('hidden'); if (!p.classList.contains('hidden')) p.querySelector('input').focus(); window.dispatchEvent(new Event('resize')); },
        tocat: () => { if (selText) ctx.go(`#/katalog?q=${encodeURIComponent(selText)}`); },
        goto: (el) => { viewer && viewer.goTo(Number(el.dataset.p)); syncJump(); if (matchMedia('(max-width: 860px)').matches) $('#sp', root).classList.add('hidden'); },
        askpage: () => ctx.go(`#/assistent?manual=${encodeURIComponent(info.model)}&s=${viewer ? viewer.current : 1}`),
        annot: () => setAnnot(!annotOn),
        tool: (el) => annot && annot.setTool(el.dataset.t), color: (el) => annot && annot.setColor(el.dataset.c),
        undo: () => annot && annot.undo(), redo: () => annot && annot.redo(), clearpage: () => annot && viewerA && annot.clearPage(viewerA.current),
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
      const gp = $('#gp', root);
      gp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && viewer) { viewer.goTo(Number(e.target.value)); syncJump(); e.target.blur(); } });
      gp.addEventListener('change', () => { if (viewer) { viewer.goTo(Number(gp.value)); syncJump(); } });
      gp.addEventListener('focus', () => gp.select());

      // keyboard (never while typing, or while a dialog is open)
      const onKey = (e) => {
        if (!viewer || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
        if (document.querySelector('dialog[open]')) return;
        const k = e.key; let used = true;
        if (k === 'ArrowRight') viewer.next(); else if (k === 'ArrowLeft') viewer.prev();
        else if (k === 'Home') viewer.first(); else if (k === 'End') viewer.last();
        else if (k === '+' || k === '=') viewer.zoom(viewer.getZoom() * 1.25); else if (k === '-') viewer.zoom(viewer.getZoom() / 1.25);
        else if (k === '0') viewer.fitWidth();
        else if (k === 'r' || k === 'R') viewer.rotate(viewer.current, e.shiftKey ? -90 : 90);
        else if (k === 'n' || k === 'N') viewer.setNight(!viewer.isNight());
        else if (k === 'f' || k === 'F') setFocus(!focus);
        else if (k === 's' || k === 'S') setSplit(splitMode === 'off' ? 'split' : 'off');
        else if (k === 'b' || k === 'B') { viewer.back(); syncJump(); }
        else if (k === '/') { $('#sp', root).classList.remove('hidden'); $('#sp input', root).focus(); }
        else if (k === 'Escape' && focus) setFocus(false);
        else used = false;
        if (used) e.preventDefault();
      };
      document.addEventListener('keydown', onKey);

      return () => {                                           // leaving the page: stop everything
        gone = true; document.removeEventListener('selectionchange', onSel); document.removeEventListener('fullscreenchange', onFs); document.removeEventListener('keydown', onKey); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); document.body.classList.remove('pdf-focus');
        stopFit(); stopAnnState(); if (annot) annot.destroy(); if (viewerB) viewerB.destroy(); if (viewerA) viewerA.destroy();
      };
    },
  };
}
