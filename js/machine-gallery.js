// The picture panel on a machine's overview: 1-5 pictures, one main, in a chosen order. Admins and mechanics may add, reorder and remove
// (the database allows exactly that and nothing else). Thumbnails come in one query; the full picture loads when one is opened.
import { html, delegate, $ } from './util.js';
import { icon, openDialog, confirmDialog, toast } from './ui.js';
import { prepareImage } from './image-tools.js';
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
      delegate(root, {
        open: async (el) => {
          const img = await api.machines.image(el.dataset.id).catch(() => null);
          if (!img) return toast('Bilden hittades inte.', { error: true });
          await openDialog({ wide: true, body: html`<div class="stack" style="gap:12px"><img class="gallery-full" src="${img.photo}" alt="Bild på ${m.number}"><div class="actions"><button class="btn primary" data-act="close">Stäng</button></div></div>` });
        },
        main: (el) => act(() => api.machines.setMainImage(el.dataset.id), 'Huvudbilden är ändrad'),
        earlier: (el) => act(() => api.machines.reorderImages(m.id, moved(list, el.dataset.id, -1))),
        later: (el) => act(() => api.machines.reorderImages(m.id, moved(list, el.dataset.id, 1))),
        remove: async (el) => {
          if (!(await confirmDialog({ title: 'Ta bort bilden?', text: 'Bilden tas bort för alla. Det går inte att ångra.', ok: 'Ta bort', danger: true }))) return;
          act(() => api.machines.removeImage(el.dataset.id), 'Bilden är borttagen');
        },
      });
    },
  };
}
