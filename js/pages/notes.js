// Mina anteckningar: the personal annotation library. It lives in THIS browser only (IndexedDB), under the signed-in person's id - nothing is
// sent anywhere. Because a browser can lose site data (clearing history, some phones after weeks of not using the site), the page offers an
// export to a file you keep, and an import that merges such a file back in (it never deletes anything).
import { html, delegate, $, downloadText, fmtDateTime } from '../util.js';
import { icon, toast, confirmDialog } from '../ui.js';
import { openLibrary } from '../annot-store.js';
import { summarize, countAnns } from '../../modules/annotations.js';
import { safeFileName } from '../../modules/csv.js';
import { todayStockholm } from '../../modules/calendar-range.js';

export async function render(ctx) {
  const lib = await openLibrary(ctx.user.id);
  const docs = await lib.list();
  return {
    title: 'Mina anteckningar',
    html: html`<div class="stack" style="max-width:760px">
      <div class="row wrap"><h1 class="grow">Mina anteckningar</h1>
        <button class="btn" data-act="export" ${docs.length ? '' : 'disabled'}>Exportera</button>
        <label class="btn" style="cursor:pointer">Importera<input id="imp" type="file" accept="application/json,.json" class="sr"></label></div>
      <div class="banner ${lib.persistent ? '' : 'err'}">${lib.persistent ? 'Dina anteckningar sparas bara i den här webbläsaren, under ditt konto - aldrig i molnet. Exportera dem då och då som säkerhetskopia eller för att flytta till en annan enhet.' : 'Webbläsaren tillåter inte lagring just nu, så anteckningar finns bara kvar tills du stänger fliken. Exportera dem om de är viktiga.'}</div>
      ${docs.length ? docs.map((d, di) => html`<div class="card"><div class="row"><div class="grow"><h2>${d.name || d.model}</h2><div class="muted">${d.model} · ${countAnns(d)} anteckningar · ändrad ${fmtDateTime(d.updated)}</div></div>
          <a class="btn" href="#/manual/${encodeURIComponent(d.model)}">Öppna</a><button class="btn danger" data-act="del" data-i="${di}">Ta bort</button></div>
        <div class="list" style="margin-top:8px">${summarize(d).map((s) => html`<a href="#/manual/${encodeURIComponent(d.model)}?p=${s.page}" style="color:inherit;text-decoration:none"><b style="min-width:56px">s. ${s.page}</b>
          <span class="grow">${s.strokes ? `${s.strokes} ritning${s.strokes > 1 ? 'ar' : ''}` : ''}${s.strokes && s.notes.length ? ' · ' : ''}${s.notes.length ? s.notes.map((n) => n.text.slice(0, 60)).join(' | ') : ''}</span>${icon('next', 18)}</a>`)}</div></div>`)
        : html`<div class="empty"><p>Inga anteckningar än.</p><p class="muted">Öppna en manual, tryck på pennan i verktygsfältet och rita, stryk över eller lägg en anteckning.</p></div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        export: async () => {
          const data = await lib.exportAll();
          downloadText(safeFileName(`maskinpark-anteckningar-${todayStockholm()}.json`), JSON.stringify(data, null, 1), 'application/json');
          toast(`Exporterade ${data.docs.length} manual${data.docs.length === 1 ? '' : 'er'}`);
        },
        del: async (el) => {
          const d = docs[Number(el.dataset.i)];
          if (!(await confirmDialog({ title: `Ta bort alla dina anteckningar i ${d.name || d.model}?`, text: 'Det går inte att ångra. Exportera först om du vill spara dem.', ok: 'Ta bort', danger: true }))) return;
          await lib.remove(d.model, d.sha); toast('Borttaget'); ctx.refresh();
        },
      });
      $('#imp', root).addEventListener('change', async (e) => {
        const f = e.target.files[0]; e.target.value = ''; if (!f) return;
        if (f.size > 10 * 1024 * 1024) return toast('Filen är för stor.', { error: true });
        try { const n = await lib.importAll(JSON.parse(await f.text())); toast(n ? `${n} anteckningar importerades` : 'Inget nytt att importera'); ctx.refresh(); }
        catch (err) { toast(err.message && !/JSON/.test(err.message) ? err.message : 'Det där är inte en giltig anteckningsfil.', { error: true }); }
      });
    },
  };
}
