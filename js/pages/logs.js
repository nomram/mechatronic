// Loggar: (1) the console of this browser session - copy everything with one click; (2) for admins, the audit log: the
// tamper-evident record of every change. It is READ-ONLY - there is no edit or delete anywhere, for anyone. "Verifiera
// kedjan" recomputes every hash from the stored text, so a changed or removed row shows up as a break in the chain.
import { html, asHtml, esc, delegate, $ } from '../util.js';
import { icon, toast } from '../ui.js';
import * as logger from '../logger.js';
import { actionLabel, changesOf, objectName, nameMap, matches, rowText, redact, stamp } from '../../modules/audit-view.js';

export async function render(ctx) {
  const { api } = ctx;
  const tab = ctx.parts[1] === 'granskning' && ctx.isAdmin ? 'granskning' : 'konsol';
  const tabs = html`<nav class="tabs"><a href="#/loggar" aria-current="${tab === 'konsol' ? 'page' : 'false'}">Konsol</a>
    ${ctx.isAdmin ? html`<a href="#/loggar/granskning" aria-current="${tab === 'granskning' ? 'page' : 'false'}">Granskningslogg</a>` : ''}</nav>`;

  if (tab === 'konsol') {
    return {
      title: 'Loggar',
      html: html`<div class="stack"><div class="row wrap"><h1 class="grow">Loggar</h1>
          <button class="btn danger" data-act="clear">Rensa</button><button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera alla</button></div>${tabs}
        <p class="muted">Allt som händer i appen i den här webbläsarfliken. Inga lösenord eller tokens loggas.</p><div class="console" id="box" tabindex="0" aria-live="polite"></div></div>`,
      mount(root) {
        const box = $('#box', root);
        const line = (l) => `<div class="l-${esc(l.level)}">${esc(l.t.toISOString().slice(11, 23))} ${esc(l.level.toUpperCase().padEnd(5))} ${esc(l.msg)}</div>`;
        box.innerHTML = logger.getLines().map(line).join('') || '<span class="muted">Tomt</span>';
        box.scrollTop = box.scrollHeight;
        const off = logger.subscribe((l) => { if (!box.isConnected) return off(); box.insertAdjacentHTML('beforeend', line(l)); box.scrollTop = box.scrollHeight; });
        delegate(root, {
          copy: async () => {
            const ok = await logger.copyAll();
            toast(ok ? `Kopierade ${logger.getLines().length} rader` : 'Kunde inte kopiera automatiskt - markera texten och kopiera.', { error: !ok });
            if (ok) { try { await api.audit.clientEvent('log.copied', { lines: logger.getLines().length }); } catch { /* the console works without it */ } }
          },
          clear: () => { logger.clearLog(); box.innerHTML = '<span class="muted">Tomt</span>'; },
        });
      },
    };
  }

  // names for the ids in the log; without them the log still reads, with short ids instead
  const [rows, head, machines, users, events] = await Promise.all([api.audit.list(1000), api.audit.head(),
    api.machines.list({ includeArchived: true }).catch(() => []), api.users.list().catch(() => []), api.events.list().catch(() => [])]);
  const names = nameMap({ machines, users, events });
  const actors = [...new Set(rows.map((r) => r.actor_email || 'system'))].sort((a, b) => a.localeCompare(b, 'sv'));
  const kinds = [...new Set(rows.map(actionLabel))].sort((a, b) => a.localeCompare(b, 'sv'));
  const filter = { q: '', who: '', what: '' }; let shown = 200;
  const change = (c) => html`<div><span class="muted">${c.label}:</span> ${c.was ? html`<s class="muted">${c.from}</s> → ` : ''}<span>${c.to}</span></div>`;
  const line = (r) => {
    const changes = changesOf(r, names);
    const [day, time] = stamp(r.ts).split(' ');
    return html`<tr><td class="nowrap">${day}<div>${time}</div><div class="muted small">#${r.id}</div></td>
      <td>${names.get(r.actor) || r.actor_email || 'system'}${names.get(r.actor) ? html`<div class="muted small audit-mail">${r.actor_email}</div>` : ''}</td>
      <td><b>${actionLabel(r)}</b><div>${objectName(r, names)}</div></td>
      <td class="audit-what">${changes.slice(0, 3).map(change)}<details data-id="${r.id}"><summary>${changes.length > 3 ? `Visa alla ${changes.length} och detaljer` : 'Detaljer'}</summary><div class="more"></div></details></td></tr>`;
  };
  // the long part of a row is only built when it is opened
  const more = (r) => html`${changesOf(r, names).slice(3).map(change)}
    <dl><dt>Kod</dt><dd>${r.action}</dd><dt>Objekt-id</dt><dd>${r.entity} · ${r.entity_id || '—'}</dd><dt>Användar-id</dt><dd>${r.actor || 'system'}</dd><dt>Exakt tid</dt><dd>${r.ts}</dd>
      <dt>Kontrollsumma</dt><dd>${r.hash || '—'}</dd><dt>Föregående</dt><dd>${r.prev_hash || '—'}</dd></dl>
    <pre>${JSON.stringify(redact(r.details || {}), null, 2)}</pre>`;
  const picked = () => rows.filter((r) => matches(r, filter, names));
  const list = () => {
    const found = picked();
    return html`<div class="card scroll-x"><table class="t audit"><thead><tr><th>Tid</th><th>Vem</th><th>Händelse</th><th>Vad som ändrades</th></tr></thead><tbody>
      ${found.slice(0, shown).map(line)}</tbody></table></div>
      <div class="row wrap"><p class="muted grow">Visar ${Math.min(shown, found.length)} av ${found.length} rader (av de ${rows.length} senaste).</p>
        ${found.length > shown ? html`<button class="btn" data-act="older">Visa fler</button>` : ''}</div>`;
  };
  return {
    title: 'Granskningslogg',
    html: html`<div class="stack"><div class="row wrap"><h1 class="grow">Loggar</h1>
        <button class="btn" data-act="verify">${icon('shield', 18)} Verifiera kedjan</button><button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera visade</button></div>${tabs}
      <div class="card flat"><b>Skrivskyddad.</b> Varje rad innehåller en kontrollsumma av raden före (en kedja). Ändras eller tas en rad bort bryts kedjan och "Verifiera" pekar ut var. Senaste länk: <code>#${head.id}</code> <code style="word-break:break-all">${head.hash.slice(0, 16)}…</code>
        <div class="muted" style="margin-top:4px">Den senaste kontrollsumman förankras dagligen i Bitcoin-kedjan (OpenTimestamps) och kopieras till en andra databas, så en förstörd databas inte kan skriva om historiken obemärkt.</div></div>
      <div id="vr"></div>
      <div class="row wrap audit-filter" style="gap:8px">
        <input type="search" id="aq" class="grow" placeholder="Sök: maskin, namn, fält, värde…" aria-label="Sök i loggen" autocomplete="off">
        <select id="awho" aria-label="Vem"><option value="">Alla personer</option>${actors.map((a) => html`<option value="${a}">${a}</option>`)}</select>
        <select id="awhat" aria-label="Händelse"><option value="">Alla händelser</option>${kinds.map((k) => html`<option value="${k}">${k}</option>`)}</select></div>
      <div id="alist">${list()}</div></div>`,
    mount(root) {
      const redraw = () => { $('#alist', root).innerHTML = asHtml(list()); };
      for (const [id, key] of [['#aq', 'q'], ['#awho', 'who'], ['#awhat', 'what']]) $(id, root).addEventListener('input', (e) => { filter[key] = e.target.value; shown = 200; redraw(); });
      // "toggle" does not bubble, so it is caught on the way down
      root.addEventListener('toggle', (e) => {
        const d = e.target; if (!d.open || !d.dataset || !d.dataset.id) return;
        const box = d.querySelector('.more'); if (box.childElementCount) return;
        const r = rows.find((x) => String(x.id) === d.dataset.id); if (r) box.innerHTML = asHtml(more(r));
      }, true);
      delegate(root, {
        older: () => { shown += 200; redraw(); },
        copy: async () => {
          const found = picked();
          const ok = await logger.copyAll(found.slice().reverse().map((r) => rowText(r, names)).join('\n')); toast(ok ? `Kopierade ${found.length} rader` : 'Kunde inte kopiera.', { error: !ok });
        },
        verify: async (el) => {
          el.disabled = true; const box = $('#vr', root); box.innerHTML = '<div class="muted">Kontrollerar kedjan…</div>';
          try {
            const r = await api.audit.verify();
            box.innerHTML = (r.ok ? html`<div class="banner ok">${icon('shield', 16)} Hela kedjan stämmer: ${r.checked} rader kontrollerade, ingen har ändrats eller tagits bort.</div>`
              : html`<div class="banner err">${icon('warn', 16)} Kedjan är bruten vid rad <b>${r.broken_at}</b> (${r.reason || 'raden stämmer inte med sin kontrollsumma'}). Någon har ändrat eller tagit bort data. Hämta kopian från den andra databasen och jämför.</div>`).__raw;
          } catch (e) { box.innerHTML = html`<div class="banner err">${e.message}</div>`.__raw; } finally { el.disabled = false; }
        },
      });
    },
  };
}
