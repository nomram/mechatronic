// "Tekniska data": a model's technical text as the bullet list the website uses, with a button to the model's page on the website.
import { html } from './util.js';
import { icon } from './ui.js';
import { specItems, modelSiteUrl } from '../modules/spec-list.js';

/** @returns the card as markup, or '' when the model has neither text nor a page on the website */
export function specCard(model, { title = 'Tekniska data', empty = '' } = {}) {
  if (!model) return '';
  const { intro, items } = specItems(model.notes);
  const url = modelSiteUrl(model.code);
  if (!intro && !url) return empty ? html`<div class="card stack" style="gap:8px"><h2>${title}</h2><p class="muted">${empty}</p></div>` : '';
  return html`<section class="card stack spec-card" style="gap:10px"><div class="row wrap"><h2 class="grow">${title}</h2>
      ${url ? html`<a class="btn sm" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Öppna ${model.name} på betongakuten.se (öppnas i en ny flik)">${icon('link', 16)} Se på webbplatsen</a>` : ''}</div>
    ${intro ? html`<p style="margin:0">${intro}</p>` : html`<p class="muted" style="margin:0">${empty}</p>`}
    ${items.length ? html`<ul class="spec-list">${items.map((x) => x.label ? html`<li><b>${x.label}:</b> ${x.value}</li>` : html`<li>${x.text}</li>`)}</ul>` : ''}</section>`;
}
