// Admin > Modeller > Ladda upp manual: turns a PDF into an encrypted, searchable manual - entirely in this browser - and publishes it.
//
//   1. read the PDF, take the text of every page,           2. OCR the pages that are only images (Swedish + English + German),
//   3. build the search index the assistant uses,           4. encrypt PDF and index with a new key,
//   5. publish: commit the encrypted files to GitHub (the Pages site then updates itself), store the key in the database - or download the
//      files as a ZIP, or keep a draft in this browser and publish at a better moment (on Wi-Fi, with the token at hand).
// The plain PDF never leaves the browser; GitHub only ever receives the encrypted files.
import { config } from './config.js';
import { html, $, formField } from './util.js';
import { icon, openDialog, toast } from './ui.js';
import { openPdfForUpload, createOcr, withTimerFrames } from './ocr.js';
import { buildManualPackage, BuildCancelled } from '../modules/manual-build.js';
import { publishFiles, checkToken, PublishError } from './github-publish.js';
import { saveDraft, getDraft, removeDraft } from './manual-drafts.js';
import { safeFileName } from '../modules/csv.js';
import * as logger from './logger.js';

const MAX_PDF = 150 * 1048576;
const JSZIP = { src: 'https://cdn.jsdelivr.net/npm/jszip@3.10.2/dist/jszip.min.js', integrity: 'sha384-DdGlNq+wVXAn83gXqwyeFHB7iyXy6L0rLrNzgDmhKWPjiJLg9vj6qosYmZmkMfQ+' };
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const fmtTime = (s) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`);

/** the whole job: PDF bytes -> package. Exported so it can be driven without the dialog (tests, scripts). */
export async function processPdfFile({ file, model, name, ocrOn = true, onPhase = () => {}, signal }) {
  if (!file || file.size < 100) throw new Error('Välj en PDF-fil.');
  if (file.size > MAX_PDF) throw new Error(`Filen är för stor (${mb(file.size)}). Dela upp den eller minska den; gränsen är ${mb(MAX_PDF)}.`);
  return withTimerFrames(async () => {
    onPhase({ phase: 'read', text: 'Läser PDF-filen…' });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await openPdfForUpload(bytes);
    let ocr = null;
    try {
      onPhase({ phase: 'text', text: `Läser texten på ${doc.numPages} sidor…`, done: 0, total: doc.numPages });
      const pages = await doc.extractText((d, t) => onPhase({ phase: 'text', text: `Läser texten: sida ${d} av ${t}`, done: d, total: t }));
      const scanned = pages.filter((p) => p.text.replace(/\s/g, '').length < 20).length;
      if (scanned && ocrOn) ocr = await createOcr({ onStatus: (t, p) => onPhase({ phase: 'ocrsetup', text: `OCR: ${t}${typeof p === 'number' ? ` ${Math.round(p * 100)} %` : ''}` }) });
      let started = 0;
      const pkg = await buildManualPackage({
        pdf: bytes, model, name, pages, signal,
        ocr: ocr ? async (n) => { if (!started) started = Date.now(); const canvas = await doc.renderPage(n); try { return await ocr.recognize(canvas); } finally { canvas.width = 0; canvas.height = 0; } } : null,
        onProgress: (p) => {
          if (p.phase === 'ocr') { const per = p.done ? (Date.now() - started) / p.done / 1000 : 0; onPhase({ phase: 'ocr', text: `OCR: sida ${Math.min(p.done + 1, p.total)} av ${p.total} skannade sidor${per ? ` - ungefär ${fmtTime(per * (p.total - p.done))} kvar` : ''}`, done: p.done, total: p.total }); }
          else if (p.phase === 'index') onPhase({ phase: 'index', text: 'Bygger sökindex…' });
          else if (p.phase === 'encrypt') onPhase({ phase: 'encrypt', text: `Krypterar… (${p.done}/${p.total})`, done: p.done, total: p.total });
        },
      });
      pkg.scannedButNoOcr = scanned && !ocr ? scanned : 0;
      return pkg;
    } finally { if (ocr) await ocr.terminate(); doc.destroy(); }
  });
}

let zipLoading = null;
function loadJsZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (zipLoading) return zipLoading;
  zipLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = JSZIP.src; s.integrity = JSZIP.integrity; s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.JSZip); s.onerror = () => { zipLoading = null; reject(new Error('ZIP-biblioteket kunde inte hämtas.')); }; document.head.appendChild(s);
  });
  return zipLoading;
}

/**
 * @param {{api:object, user:{id:string}, go:Function}} ctx
 * @param {{code:string, name?:string, manual_public?:boolean, docOf?:string, position?:number}} model   (docOf = the model a further document belongs to)
 */
export async function openManualUpload(ctx, model) {
  const { api } = ctx; const gh = config.github || {}; const ghReady = !!(gh.owner && gh.repo);
  const ac = new AbortController(); let pkg = null; let opts = { isPublic: !!model.manual_public, name: model.name || model.code }; let draftSaved = false; let published = false; let useDraft = () => {};
  const register = () => (model.docOf
    ? api.documents.set({ code: model.code, model: model.docOf, title: opts.name, key: pkg.key, path: pkg.dir, isPublic: opts.isPublic, position: model.position })
    : api.manuals.set({ model: model.code, key: pkg.key, path: pkg.dir, isPublic: opts.isPublic }));
  const existingDraft = await getDraft(ctx.user.id, model.code).catch(() => null);

  const summary = (p) => html`<dl class="kv" style="grid-template-columns:150px 1fr">
      <dt>Sidor</dt><dd>${p.stats.pages}</dd>
      <dt>Skannade sidor</dt><dd>${p.stats.scanned ? `${p.stats.scanned} (${p.stats.ocrRead} lästes med OCR${p.stats.ocrFailed.length ? `, ${p.stats.ocrFailed.length} gick inte att läsa` : ''})` : 'inga - alla sidor har text'}</dd>
      <dt>Sökbara avsnitt</dt><dd>${p.stats.passages}</dd><dt>Storlek att publicera</dt><dd>${mb(p.stats.totalBytes)} i ${p.stats.files} filer</dd></dl>
    ${p.scannedButNoOcr ? html`<div class="banner">${p.scannedButNoOcr} sidor saknar text och OCR var avstängt: de går inte att söka i.</div>` : ''}
    ${p.stats.empty.length ? html`<div class="banner">Sidor utan läsbar text: ${p.stats.empty.slice(0, 15).join(', ')}${p.stats.empty.length > 15 ? ' …' : ''}. De är med i PDF-filen men syns inte i sökningen.</div>` : ''}
    ${p.stats.totalBytes > 80 * 1048576 ? html`<div class="banner">Över 80 MB: GitHub-repot växer snabbt (rekommenderad gräns är 1 GB totalt). Överväg att minska PDF-filen.</div>` : ''}`;

  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">Ladda upp manual - ${model.code}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <div id="mu-form">
        <p class="muted">PDF-filen bearbetas här i webbläsaren: texten läses ut, skannade sidor läses med OCR, ett sökindex byggs och allt krypteras med en ny nyckel. Först därefter publiceras de <b>krypterade</b> filerna. Håll fliken öppen under bearbetningen (en skannad manual kan ta lång tid - använd en dator).</p>
        ${existingDraft ? html`<div class="banner ok">Det finns ett sparat utkast för ${model.code} (${mb(existingDraft.files.reduce((n, f) => n + f.data.length, 0))}, ${new Date(existingDraft.createdAt).toLocaleString('sv-SE')}). <button class="btn text" data-act="mu-usedraft" style="height:28px;min-height:28px">Fortsätt med utkastet</button></div>` : ''}
        <form id="muf" class="stack" style="gap:12px">
          <label class="field"><span>PDF-fil (max ${mb(MAX_PDF)})</span><input type="file" name="pdf" accept="application/pdf,.pdf" required></label>
          <label class="field"><span>Namn i appen</span><input type="text" name="name" maxlength="120" value="${opts.name}"></label>
          <label class="check"><input type="checkbox" name="ocr" checked> OCR på sidor som saknar text</label>
          <label class="check"><input type="checkbox" name="pub" ${opts.isPublic ? 'checked' : ''}> Offentlig: kunder som skannar QR-koden får öppna manualen</label>
          <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Starta bearbetning</button></div>
        </form>
      </div>
      <div id="mu-run" class="hidden stack" style="gap:10px"><div id="mu-text" aria-live="polite"><b>Startar…</b></div><div class="progress"><i id="mu-bar" style="width:0%"></i></div>
        <div class="muted">Stäng inte fliken och lägg inte datorn i vänteläge. Om du stänger den här rutan avbryts bearbetningen.</div>
        <div class="actions"><button type="button" class="btn" data-act="mu-cancel">Avbryt bearbetningen</button></div></div>
      <div id="mu-done" class="hidden stack" style="gap:12px"></div>`,
    on: {
      'mu-cancel': () => ac.abort(),
      'mu-usedraft': () => useDraft(),
      'mu-copykey': async () => { try { await navigator.clipboard.writeText(pkg.key); toast('Nyckeln är kopierad'); } catch { toast('Markera nyckeln och kopiera manuellt.', { error: true }); } },
      'mu-register': async () => { try { await register(); published = true; toast('Nyckeln är registrerad i appen'); } catch (e) { toast(e.message, { error: true }); } },
      'mu-zip': async () => {
        try {
          toast('Packar ZIP…', { ms: 1500 }); const Z = await loadJsZip(); const zip = new Z();
          for (const f of pkg.files) zip.file(f.path, f.data, { compression: 'STORE' });         // already encrypted: compressing gains nothing
          const blob = await zip.generateAsync({ type: 'blob' }); const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = url; a.download = safeFileName(`manual-${pkg.model}.zip`); a.style.display = 'none'; document.body.appendChild(a); a.click();
          setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 5000);
        } catch (e) { toast(e.message, { error: true }); }
      },
      'mu-draft': async (el) => {
        try { await saveDraft({ user: ctx.user.id, model: pkg.model, name: opts.name, key: pkg.key, isPublic: opts.isPublic, files: pkg.files, stats: pkg.stats }); draftSaved = true; el.disabled = true; toast('Utkastet är sparat i den här webbläsaren. Öppna Ladda upp manual igen när du vill publicera.'); }
        catch (e) { toast(e.message || 'Utkastet kunde inte sparas.', { error: true }); }
      },
      'mu-publish': async (el, e, c) => {
        const dlg = c.dlg; const token = dlg.querySelector('#mu-token').value.trim(); const log = dlg.querySelector('#mu-pub');
        if (!token) { log.textContent = 'Klistra in din GitHub-token först.'; return; }
        el.disabled = true; log.textContent = 'Kontrollerar token…';
        try {
          const chk = await checkToken({ token, owner: gh.owner, repo: gh.repo });
          if (!chk.ok) throw new PublishError('forbidden', chk.why);
          const r = await publishFiles({ token, owner: gh.owner, repo: gh.repo, branch: gh.branch || 'main', files: pkg.files, message: `Lägg till manual ${pkg.model}`,
            onProgress: (p) => { log.textContent = `${p.step}… ${p.total ? `${p.done}/${p.total}` : ''}`; } });
          dlg.querySelector('#mu-token').value = '';                                            // the token is not kept anywhere
          await register();
          published = true; await removeDraft(ctx.user.id, model.code).catch(() => {});
          log.innerHTML = '';
          const ok = document.createElement('div'); ok.className = 'banner ok';
          ok.append('Klart! Filerna är publicerade och nyckeln är registrerad. Sidan uppdateras när GitHub Pages har byggt klart (ungefär 1-2 minuter). ');
          const link = document.createElement('a'); link.href = r.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Visa commit'; ok.appendChild(link); log.appendChild(ok);
          if (r.removed.length) log.append(`Äldre filer som togs bort: ${r.removed.length}.`);
        } catch (err) { el.disabled = false; log.textContent = err instanceof PublishError ? err.message : `Det gick inte: ${err.message || 'okänt fel'}`; logger.warn('Publicering misslyckades:', err && err.code); }
      },
    },
    onOpen: (dlg) => {
      const show = (id) => ['mu-form', 'mu-run', 'mu-done'].forEach((x) => dlg.querySelector('#' + x).classList.toggle('hidden', x !== id));
      const showDone = () => {
        show('mu-done');
        $('#mu-done', dlg).innerHTML = html`<h3>Resultat</h3>${summary(pkg)}
          <div class="card flat"><h3>Nyckel till manualen</h3><p class="muted" style="margin:4px 0">Spara den på ett säkert ställe (lösenordshanterare). Den registreras i appen när du publicerar, och behövs om filerna någonsin ska krypteras om.</p>
            <div class="row wrap"><code style="word-break:break-all">${pkg.key}</code><button class="btn text" data-act="mu-copykey">Kopiera</button></div></div>
          <div class="card"><h3>Publicera till GitHub</h3>
            ${ghReady ? html`<p class="muted" style="margin:4px 0 8px">Skapa en <b>fine-grained token</b> på GitHub (Settings > Developer settings): endast repot <b>${gh.owner}/${gh.repo}</b>, behörighet <b>Contents: Read and write</b>, kort giltighetstid. Den används bara nu och sparas inte. Commit görs med din noreply-adress, aldrig din privata e-post.</p>
              <div class="row wrap"><label class="field grow" style="min-width:220px"><span class="sr">GitHub-token</span><input type="password" id="mu-token" placeholder="github_pat_…" autocomplete="off" maxlength="300"></label><button class="btn primary" data-act="mu-publish">Publicera nu</button></div><div id="mu-pub" class="muted" style="margin-top:6px"></div>`
              : html`<p class="muted">GitHub-repot är inte inställt i den här versionen av sidan (variabeln GITHUB_REPOSITORY sätts av Pages-bygget). Använd ZIP eller utkast nedan.</p><div id="mu-pub"></div>`}</div>
          <div class="row wrap"><button class="btn" data-act="mu-zip">Ladda ner som ZIP</button><button class="btn" data-act="mu-draft">Spara som utkast (publicera senare)</button><button class="btn" data-act="mu-register">Registrera bara nyckeln i appen</button><span class="grow"></span><button class="btn text" data-act="close">Stäng</button></div>
          <p class="muted" style="margin:0">ZIP: packa upp i repots rot (mappen <code>${pkg.dir}</code>), commit och push - registrera sedan nyckeln. Utkast: ligger kvar i den här webbläsaren tills du publicerar eller tar bort det.</p>`.__raw;
      };
      useDraft = () => {
        if (!existingDraft) return;
        pkg = { key: existingDraft.key, model: existingDraft.model, dir: `manuals/${existingDraft.model}`, files: existingDraft.files, stats: existingDraft.stats };
        opts = { isPublic: existingDraft.isPublic, name: existingDraft.name }; showDone();
      };
      dlg.querySelector('#muf').addEventListener('submit', async (e) => {
        e.preventDefault(); const f = formField(e.target); const file = e.target.elements.pdf.files[0];
        opts = { isPublic: !!f.pub, name: f.name || model.code };
        show('mu-run'); const text = dlg.querySelector('#mu-text'); const bar = dlg.querySelector('#mu-bar');
        try {
          pkg = await processPdfFile({ file, model: model.code, name: opts.name, ocrOn: !!f.ocr, signal: ac.signal,
            onPhase: (p) => { text.innerHTML = ''; const b = document.createElement('b'); b.textContent = p.text; text.appendChild(b); bar.style.width = p.total ? `${Math.round((p.done / p.total) * 100)}%` : '8%'; } });
          showDone();
        } catch (err) {
          show('mu-form');
          if (err instanceof BuildCancelled) toast('Bearbetningen avbröts.'); else { toast(err.message || 'Bearbetningen misslyckades.', { error: true }); logger.error('Manualuppladdning:', err); }
        }
      });
    },
  });
  ac.abort();                                                          // closing the dialog stops any work still running
  return { published, draftSaved };
}
