// Loggar: (1) the console of this browser session - copy everything with one click; (2) for admins, the audit log: the
// tamper-evident record of every change. It is READ-ONLY - there is no edit or delete anywhere, for anyone. "Verifiera
// kedjan" recomputes every hash from the stored text, so a changed or removed row shows up as a break in the chain.
import { html, raw, esc, delegate, $, fmtDateTime } from '../util.js';
import { icon, toast } from '../ui.js';
import * as logger from '../logger.js';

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

  const [rows, head] = await Promise.all([api.audit.list(500), api.audit.head()]);
  const brief = (r) => { try { return JSON.stringify(r.details).slice(0, 140); } catch { return ''; } };
  return {
    title: 'Granskningslogg',
    html: html`<div class="stack"><div class="row wrap"><h1 class="grow">Loggar</h1>
        <button class="btn" data-act="verify">${icon('shield', 18)} Verifiera kedjan</button><button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera alla</button></div>${tabs}
      <div class="card flat"><b>Skrivskyddad.</b> Varje rad innehåller en kontrollsumma av raden före (en kedja). Ändras eller tas en rad bort bryts kedjan och "Verifiera" pekar ut var. Senaste länk: <code>#${head.id}</code> <code style="word-break:break-all">${head.hash.slice(0, 16)}…</code>
        <div class="muted" style="margin-top:4px">Den senaste kontrollsumman förankras dagligen i Bitcoin-kedjan (OpenTimestamps) och kopieras till en andra databas, så en förstörd databas inte kan skriva om historiken obemärkt.</div></div>
      <div id="vr"></div>
      <div class="card scroll-x"><table class="t"><thead><tr><th>#</th><th>Tid</th><th>Vem</th><th>Händelse</th><th>Objekt</th><th>Detaljer</th></tr></thead><tbody>
        ${rows.map((r) => html`<tr><td>${r.id}</td><td style="white-space:nowrap">${fmtDateTime(r.ts)}</td><td>${r.actor_email || 'system'}</td><td>${r.action}</td><td>${r.entity}${r.entity_id ? ' · ' + String(r.entity_id).slice(0, 8) : ''}</td><td class="muted" style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${brief(r)}">${brief(r)}</td></tr>`)}
      </tbody></table></div><p class="muted">Visar de ${rows.length} senaste raderna.</p></div>`,
    mount(root) {
      delegate(root, {
        copy: async () => {
          const text = rows.slice().reverse().map((r) => `${r.id}\t${r.ts}\t${r.actor_email || 'system'}\t${r.action}\t${r.entity}\t${r.entity_id || ''}\t${brief(r)}`).join('\n');
          const ok = await logger.copyAll(text); toast(ok ? `Kopierade ${rows.length} rader` : 'Kunde inte kopiera.', { error: !ok });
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
