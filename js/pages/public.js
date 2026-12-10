// The PUBLIC pages - what anyone sees after scanning a QR code, no login: machine name and type, whether it is free or how
// many days remain, the manual, and one-tap ways to extend the rental or reach the contact (mail / SMS / phone).
// It never shows repair history, notes, serial or order numbers: the database's public_machine() does not return them.
import { html, raw, delegate, $, machineUrl, fmtDate, formField } from '../util.js';
import { icon, openDialog, toast } from '../ui.js';
import { stateLabel, daysRemainingLabel } from '../../modules/availability.js';
import { looseMachineNumber } from '../../modules/machine-number.js';
import { prolongMessage, mailtoLink, smsLink, telLink, shareLinks, normalizePhone } from '../../modules/contact-links.js';
import { cleanText, cleanUrl } from '../../modules/sanitize.js';

const stateBadge = (a) => html`<span class="state ${a.state}"><span class="dot"></span>${stateLabel(a)}${a.state !== 'ledig' && a.days_remaining ? html` · ${daysRemainingLabel(a.days_remaining)}` : ''}</span>`;

export async function render(ctx) {
  const { api } = ctx;
  if (ctx.view === 'machine') return machinePage(ctx);
  if (ctx.view === 'fleet') return fleetPage(ctx);
  if (ctx.view === 'msg') return msgPage(ctx);
  if (ctx.view === 'notfound') return { title: 'Hittades inte', html: html`<div class="empty"><h1>Sidan finns inte</h1><p><a href="#/">Till startsidan</a></p></div>` };

  // landing
  return {
    html: html`<div class="landing"><div class="box stack">
        <div><span class="logo lg" aria-hidden="true">M</span></div>
        <h1>${ctx.config.appName}</h1>
        <form id="f" class="search" style="max-width:none" autocomplete="off"><span class="ico">${icon('search')}</span>
          <input type="search" name="n" placeholder="Maskinnummer, t.ex. IC325-1" aria-label="Maskinnummer" autocapitalize="characters" autofocus></form>
        <div class="row wrap" style="justify-content:center"><a class="btn" href="#/flotta">Alla maskiner</a><a class="btn primary" href="#/login">Logga in</a></div>
        <p class="muted">Skanna QR-koden på maskinen för att se status och manual.</p></div></div>`,
    mount(root) {
      $('#f', root).addEventListener('submit', (e) => { e.preventDefault(); const typed = cleanText(formField(e.target).n, { max: 40 }); const n = looseMachineNumber(typed) || typed.toUpperCase(); if (n) ctx.go(`#/m/${encodeURIComponent(n)}`); });
    },
  };
}

async function fleetPage(ctx) {
  const fleet = await ctx.api.public.fleet();
  return {
    title: 'Alla maskiner',
    html: html`<div class="stack"><div class="row"><a class="icon-btn" href="#/" aria-label="Tillbaka">${icon('back')}</a><h1>Alla maskiner</h1></div>
      ${fleet.length ? html`<div class="card"><div class="list">${fleet.map((m) => html`<a href="#/m/${encodeURIComponent(m.number)}" style="color:inherit;text-decoration:none">
        <div class="grow"><b>${m.number}</b><div class="muted">${m.name || m.model}</div></div>${stateBadge(m.availability)}</a>`)}</div></div>` : html`<div class="empty">Inga maskiner att visa.</div>`}</div>`,
  };
}

async function msgPage(ctx) {
  const code = ctx.parts[1];
  const m = { confirmed: ['Prenumerationen är bekräftad', 'Du får nu uppdateringar om maskinparken. Varje mejl har en länk för att avsluta.'],
    unsubscribed: ['Prenumerationen är avslutad', 'Du får inga fler uppdateringar.'] }[code] || ['Länken fungerar inte', 'Länken är ogiltig eller har redan använts.'];
  return { html: html`<div class="landing"><div class="box stack"><h1 style="font-size:28px">${m[0]}</h1><p class="muted">${m[1]}</p><a class="btn" href="#/">Till startsidan</a></div></div>` };
}

async function machinePage(ctx) {
  const { api } = ctx;
  const number = ctx.parts[1];
  const m = await api.public.machine(number);
  if (!m) {
    return { title: 'Maskinen hittades inte', html: html`<div class="empty stack"><h1>Maskinen hittades inte</h1><p>Kontrollera numret eller skanna QR-koden igen.</p><div><a class="btn" href="#/flotta">Alla maskiner</a></div></div>` };
  }
  const a = m.availability; const c = m.contact || {};
  const phone = normalizePhone(c.phone);
  const url = machineUrl(m.number);
  const manual = cleanUrl(m.manual_url);   // belt and braces: only an http(s) link can ever become a clickable href
  const prolong = prolongMessage({ number: m.number, until: a.until || '', name: '' });

  return {
    title: m.number,
    html: html`<div class="stack">
      <div class="hero ${a.state}">
        <div class="muted">${m.manufacturer ? m.manufacturer + ' · ' : ''}${m.model}</div>
        <div class="num">${m.number}</div>
        ${m.name ? html`<div class="muted">${m.name}</div>` : ''}
        <div class="spacer"></div>${stateBadge(a)}
        ${a.state !== 'ledig' && a.until ? html`<p class="muted" style="margin-top:12px">Ledig igen ${fmtDate(a.until)}</p>` : ''}
        ${a.inspecting ? html`<p class="muted" style="margin-top:12px">Kontrolleras efter återlämning</p>` : ''}
        ${a.next_start && a.state === 'ledig' ? html`<p class="muted" style="margin-top:12px">Nästa bokning börjar ${fmtDate(a.next_start)}</p>` : ''}
      </div>

      <div class="actions-big">
        ${a.state !== 'ledig' && !a.inspecting ? html`<button class="btn primary big" data-act="prolong">${icon('calendar', 20)} Förläng hyran</button>` : ''}
        ${phone ? html`<a class="btn big" href="${telLink(phone)}" data-native="1">${icon('phone', 20)} Ring ${c.name || ''}</a>` : ''}
        ${m.manual_model ? html`<a class="btn big" href="#/manual/${encodeURIComponent(m.manual_model)}">${icon('book', 20)} Manual</a>` : manual ? html`<a class="btn big" href="${manual}" target="_blank" rel="noopener noreferrer" data-native="1">${icon('book', 20)} Manual</a>` : ''}
        <button class="btn big" data-act="share">${icon('share', 20)} Dela</button>
      </div>

      ${m.accessories && m.accessories.length ? html`<div class="card flat"><h3>Tillbehör</h3><div class="row wrap" style="margin-top:8px">${m.accessories.map((x) => html`<span class="badge">${x}</span>`)}</div></div>` : ''}

      <div class="card">
        <h2>Behöver du hjälp, material eller fler maskiner?</h2>
        <p class="muted" style="margin-top:6px">${c.name ? `Kontakta ${c.name}` : 'Kontakta oss'} - service, reservdelar och fler maskiner.</p>
        <div class="row wrap" style="margin-top:12px">
          ${phone ? html`<a class="btn" href="${telLink(phone)}" data-native="1">${icon('phone', 18)} ${c.phone}</a>
            <a class="btn" href="${smsLink({ to: phone, body: `Hej! Gäller maskin ${m.number}: ` })}" data-native="1">${icon('sms', 18)} SMS</a>` : ''}
          ${c.email ? html`<a class="btn" href="${mailtoLink({ to: c.email, subject: `Maskin ${m.number}`, body: `Hej!\nGäller maskin ${m.number}.\n` })}" data-native="1">${icon('mail', 18)} E-post</a>` : ''}
          ${!phone && !c.email ? html`<span class="muted">Kontaktuppgifter saknas än.</span>` : ''}
        </div>
      </div>

      <div class="card flat">
        <h3>Få uppdateringar om maskinparken</h3>
        <form id="sub" class="row wrap" style="margin-top:8px"><label class="grow field" style="min-width:200px"><span class="sr">E-post</span><input type="email" name="email" placeholder="din@epost.se" autocomplete="email" required></label>
          <button class="btn" type="submit">Prenumerera</button></form>
        <p class="muted" style="margin:8px 0 0">Du får först ett mejl där du bekräftar. Avsluta när du vill.</p>
      </div>
      <div class="row wrap muted" style="justify-content:center"><a href="#/flotta">Alla maskiner</a> · <a href="#/login">Personal: logga in</a></div>
    </div>`,
    mount(root) {
      delegate(root, {
        prolong: async () => {
          await openDialog({
            body: html`<div class="row"><h2 class="grow">Förläng hyran</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
              <p class="muted">Välj hur du vill höra av dig. Meddelandet är redan ifyllt - du skickar det själv från din egen app.</p>
              <div class="stack" style="gap:10px">
                ${c.email ? html`<a class="btn primary big block" data-native="1" href="${mailtoLink({ to: c.email, subject: prolong.subject, body: prolong.body })}">${icon('mail', 20)} E-post</a>` : ''}
                ${phone ? html`<a class="btn big block" data-native="1" href="${smsLink({ to: phone, body: prolong.body })}">${icon('sms', 20)} SMS</a>
                  <a class="btn big block" data-native="1" href="${telLink(phone)}">${icon('phone', 20)} Ring ${c.name || ''}</a>` : ''}
                ${!c.email && !phone ? html`<p class="muted">Kontaktuppgifter saknas än - fråga personalen.</p>` : ''}
              </div>`,
          });
        },
        share: async () => {
          const s = shareLinks({ number: m.number, url });
          if (navigator.share) { try { await navigator.share({ title: `Maskin ${m.number}`, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
          await openDialog({
            body: html`<div class="row"><h2 class="grow">Dela maskinen</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
              <div class="stack" style="gap:10px"><a class="btn big block" data-native="1" href="${s.sms}">${icon('sms', 20)} SMS</a>
                <a class="btn big block" data-native="1" href="${s.mail}">${icon('mail', 20)} E-post</a>
                <button class="btn big block" data-act="copylink">${icon('copy', 20)} Kopiera länk</button></div>`,
            on: { copylink: async (el, e, cl) => { try { await navigator.clipboard.writeText(url); toast('Länken är kopierad'); } catch { toast(url); } cl.close(); } },
          });
        },
      });
      $('#sub', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await api.mail.subscribe(formField(e.target).email); toast('Kolla din e-post och bekräfta prenumerationen.'); e.target.reset(); }
        catch (err) { toast(err.message || 'Det gick inte att prenumerera.', { error: true }); }
      });
    },
  };
}
