// The picture panel on a machine's overview: 1-5 pictures, one main, in a chosen order. Admins and mechanics may add, reorder and remove
// (the database allows exactly that and nothing else). Thumbnails come in one query; the full picture loads when one is opened.
import { html, delegate, $ } from './util.js';
import { icon, openDialog, confirmDialog, toast, contextMenu } from './ui.js';
import { prepareImage } from './image-tools.js';
import { openImageViewer } from './image-viewer.js';
import { MAX_IMAGES, moved } from '../modules/machine-images.js';

export async function galleryPanel(ctx, m) {
  const { api } = ctx;
  const list = await api.machines.images(m.id).catch(() => []);
  const n = list.length;
  const main = list.find((p) => p.is_main) || list[0];
  const body = n ? html`
    <div class="gallery-main"><button class="gimg" data-act="open" data-id="${main.id}" aria-label="Visa bilden stor"><img src="${main.thumb}" alt="Huvudbild för ${m.number}"></button></div>
    <ul class="gallery-strip">${list.map((p, i) => html`<li class="${p.is_main ? 'is-main' : ''}">
      <button class="gimg" data-act="open" data-id="${p.id}" aria-label="Bild ${i + 1}"><img src="${p.thumb}" alt="Bild ${i + 1}" loading="lazy"></button>
      <button class="gal-x" data-act="remove" data-id="${p.id}" aria-label="Ta bort bilden" title="Ta bort bilden">${icon('close', 14)}</button>
      ${p.is_main ? html`<span class="badge ok gal-badge">Huvudbild</span>` : ''}
      <div class="gal-tools">
        <button class="icon-btn sm" data-act="earlier" data-id="${p.id}" aria-label="Flytta tidigare" ${i === 0 ? 'disabled' : ''}>${icon('prev', 16)}</button>
        <button class="icon-btn sm" data-act="later" data-id="${p.id}" aria-label="Flytta senare" ${i === n - 1 ? 'disabled' : ''}>${icon('next', 16)}</button>
        ${p.is_main ? '' : html`<button class="icon-btn sm" data-act="main" data-id="${p.id}" aria-label="Använd som huvudbild" title="Använd som huvudbild">${icon('check', 16)}</button>`}
        <button class="icon-btn sm" data-act="remove" data-id="${p.id}" aria-label="Ta bort bilden">${icon('close', 16)}</button>
      </div></li>`)}</ul>` : html`<div class="panel-note">Inga bilder än. Första bilden blir huvudbild och syns även för kunder som skannar QR-koden.</div>`;
  return {
    html: html`<section class="panel gallery"><div class="panel-head">${icon('camera', 20)}<h2>Bilder</h2><span class="muted small">${n} av ${MAX_IMAGES}</span><span class="grow"></span>
      ${n < MAX_IMAGES ? html`<label class="btn sm"><input type="file" accept="image/*" class="visually-hidden" id="gal-file">${icon('add', 18)} Lägg till bild</label>` : ''}</div>${body}</section>`,
    mount(root) {
      const act = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg); ctx.refresh(); } catch (e) { toast(e.message || 'Något gick fel', { error: true }); ctx.refresh(); } };
      const file = $('#gal-file', root);
      if (file) file.addEventListener('change', async () => {
        const f = file.files && file.files[0]; file.value = '';
        if (!f) return;
        toast('Bearbetar bilden…', { ms: 1500 });
        await act(async () => { const { photo, thumb } = await prepareImage(f); await api.machines.addImage(m.id, { photo, thumb }); }, 'Bilden är sparad');
      });
      // right click (or long press) on a picture: the same things as the buttons below it, in one menu; Delete removes the focused picture
      const idOf = (t) => { const el = t.closest('[data-id]'); return el ? el.dataset.id : null; };
      // no "are you sure?": the picture goes at once and the toast offers Ångra (the picture is kept in memory for that time and put back last in line)
      const askRemove = async (id) => {
        const p = list.find((x) => x.id === id); const full = await api.machines.image(id).catch(() => null);
        try { await api.machines.removeImage(id); } catch (e) { toast(e.message || 'Något gick fel', { error: true }); ctx.refresh(); return; }
        ctx.refresh();
        if (!full || !p) { toast('Bilden är borttagen'); return; }
        toast('Bilden är borttagen', { ms: 12000, action: 'Ångra', onAction: async () => {
          try { await api.machines.addImage(m.id, { photo: full.photo, thumb: p.thumb }); toast('Bilden är tillbaka (sist i raden)'); ctx.refresh(); } catch (e) { toast(e.message || 'Det gick inte att ångra.', { error: true }); }
        } });
      };
      root.addEventListener('contextmenu', (e) => {
        const li = e.target.closest('.gallery-strip li, .gallery-main'); if (!li) return;
        const id = li.querySelector('[data-id]') ? li.querySelector('[data-id]').dataset.id : null; if (!id) return;
        const i = list.findIndex((p) => p.id === id); const p = list[i]; if (!p) return;
        contextMenu(e, [
          { label: 'Visa stor', run: () => li.querySelector('.gimg').click() },
          p.is_main ? null : { label: 'Använd som huvudbild', run: () => act(() => api.machines.setMainImage(id), 'Huvudbilden är ändrad') },
          { label: 'Flytta tidigare', disabled: i === 0, run: () => act(() => api.machines.reorderImages(m.id, moved(list, id, -1))) },
          { label: 'Flytta senare', disabled: i === n - 1, run: () => act(() => api.machines.reorderImages(m.id, moved(list, id, 1))) },
          { label: 'Ta bort bilden…', danger: true, run: () => askRemove(id) },
        ]);
      });
      root.addEventListener('keydown', (e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && e.target.matches && e.target.matches('.gimg')) { e.preventDefault(); const id = idOf(e.target); if (id) askRemove(id); } });
      delegate(root, {
        // the full picture is fetched when it is shown (the page only holds the small ones); next / previous walk through all of the machine's pictures
        open: async (el) => {
          const at = Math.max(0, list.findIndex((p) => p.id === el.dataset.id));
          await openImageViewer({ title: m.number, index: at, items: list.map((p, n) => ({ thumb: p.thumb, alt: `Bild ${n + 1} på ${m.number}`, load: async () => { const r = await api.machines.image(p.id).catch(() => null); if (!r) throw new Error('missing'); return r.photo; } })) });
        },
        main: (el) => act(() => api.machines.setMainImage(el.dataset.id), 'Huvudbilden är ändrad'),
        earlier: (el) => act(() => api.machines.reorderImages(m.id, moved(list, el.dataset.id, -1))),
        later: (el) => act(() => api.machines.reorderImages(m.id, moved(list, el.dataset.id, 1))),
        remove: (el) => askRemove(el.dataset.id),
      });
    },
  };
}
