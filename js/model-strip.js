// A row of product pictures one scrolls sideways (swipe, or the arrows); a press opens the picture large in the viewer. Nothing for a model
// that has no extra pictures. The list is in modules/model-photos.js.
import { html, delegate, $ } from './util.js';
import { icon } from './ui.js';
import { openImageViewer } from './image-viewer.js';
import { modelPhotos } from '../modules/model-photos.js';

export function modelStrip(code, title = '') {
  const list = modelPhotos(code);
  if (!list.length) return null;
  const many = list.length > 1;
  return {
    html: html`<section class="panel mstrip-panel" aria-label="Bilder"><div class="mstrip-wrap">
      <ul class="mstrip" tabindex="0" aria-label="Bilder, bläddra i sidled">${list.map((p, i) => html`<li><button type="button" class="gimg" data-act="mphoto" data-i="${i}" aria-label="Visa bild ${i + 1} av ${list.length} stor"><img src="${p.src}" alt="${p.alt}" ${i ? html`loading="lazy"` : ''}></button></li>`)}</ul>
      ${many ? html`<button type="button" class="mstrip-nav prev" data-act="mprev" aria-label="Föregående bild">${icon('prev', 20)}</button><button type="button" class="mstrip-nav next" data-act="mnext" aria-label="Nästa bild">${icon('next', 20)}</button>` : ''}
    </div></section>`,
    mount(root) {
      const strip = $('.mstrip', root); if (!strip) return;
      const step = () => Math.max(120, Math.round(strip.clientWidth * 0.8));
      delegate(root, {
        mphoto: (el) => { openImageViewer({ title, index: Number(el.dataset.i) || 0, items: list.map((p) => ({ src: p.src, thumb: p.src, alt: p.alt })) }); },
        mprev: () => strip.scrollBy({ left: -step(), behavior: 'smooth' }),
        mnext: () => strip.scrollBy({ left: step(), behavior: 'smooth' }),
      });
    },
  };
}
