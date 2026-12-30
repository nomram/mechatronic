// The PUBLIC pages - what anyone sees after scanning a QR code (#/q/<random token>), no login: machine name and type, whether it is free or how
// many days remain, the manual, and one-tap ways to extend the rental or reach the contact (mail / SMS / phone).
// It never shows repair history, notes, serial or order numbers: the database's public_machine() does not return them.
import { html, raw, delegate, $, labelUrl, modelPic, fmtDate, formField } from '../util.js';
import { icon, logoMark, openDialog, toast } from '../ui.js';
import { stateLabel, bookedAfter, daysRemainingLabel } from '../../modules/availability.js';
import { isJpegDataUrl } from '../../modules/machine-images.js';
import { prolongMessage, mailtoLink, smsLink, telLink, shareLinks, normalizePhone } from '../../modules/contact-links.js';
import { cleanUrl } from '../../modules/sanitize.js';

const stateBadge = (a) => html`<span class="state ${a.state}"><span class="dot"></span>${stateLabel(a)}${a.state !== 'ledig' && a.days_remaining ? html` · ${daysRemainingLabel(a.days_remaining)}` : ''}</span>`;

export async function render(ctx) {
  const { api } = ctx;
  if (ctx.view === 'machine') return machinePage(ctx);
  if (ctx.view === 'msg') return msgPage(ctx);
  if (ctx.view === 'notfound') return { title: 'Hittades inte', html: html`<div class="empty"><h1>Sidan finns inte</h1><p><a href="#/">Till startsidan</a></p></div>` };

  // landing
  return {
    html: html`<div class="landing"><div class="box stack">
        <div class="logo-wrap">${logoMark(56, { draw: true })}</div>
        <h1>${ctx.config.appName}</h1>
        <div class="row wrap" style="justify-content:center"><a class="btn primary" href="#/login">Logga in</a></div>
        <p class="muted">Skanna QR-koden på maskinen för att se status och manual.</p></div></div>`,
  };
}

async function msgPage(ctx) {
  const code = ctx.parts[1];
  const ask = { confirm: ['Bekräfta prenumerationen', 'Tryck på knappen för att få uppdateringar om maskinparken.', 'Ja, jag vill prenumerera', 'confirmed'],
    unsubscribe: ['Avsluta prenumerationen', 'Tryck på knappen för att inte få fler uppdateringar.', 'Avsluta prenumerationen', 'unsubscribed'] };
  if (Object.hasOwn(ask, code) && ctx.parts[2]) {
    const [title, text, button, done] = ask[code];
    return {
      html: html`<div class="landing"><div class="box stack"><h1 style="font-size:28px">${title}</h1><p class="muted">${text}</p><button type="button" class="btn primary" data-act="answer">${button}</button></div></div>`,
      mount(root) {
        delegate(root, {
          answer: async (el) => {
            el.disabled = true;
            try { await ctx.api.mail.answer(code, ctx.parts[2]); ctx.go(`#/msg/${done}`); }
            catch (e) { el.disabled = false; toast(e.message, { error: true }); }
          },
        });
      },
    };
  }
  const known = { confirmed: ['Prenumerationen är bekräftad', 'Du får nu uppdateringar om maskinparken. Varje mejl har en länk för att avsluta.'],
    unsubscribed: ['Prenumerationen är avslutad', 'Du får inga fler uppdateringar.'] };
  const m = Object.hasOwn(known, code) ? known[code] : ['Länken fungerar inte', 'Länken är ogiltig eller har redan använts.'];   // the code comes from the address
  return { html: html`<div class="landing"><div class="box stack"><h1 style="font-size:28px">${m[0]}</h1><p class="muted">${m[1]}</p><a class="btn" href="#/">Till startsidan</a></div></div>` };
}

async function machinePage(ctx) {
  const { api } = ctx;
  const token = ctx.parts[1];
  const m = await api.public.machine(token);
  if (!m) {
    return { title: 'Maskinen hittades inte', html: html`<div class="empty stack"><h1>Maskinen hittades inte</h1><p>Koden är ogiltig eller har bytts ut. Skanna QR-koden på maskinen igen.</p></div>` };
  }
  const a = m.availability; const c = m.contact || {};
  const phone = normalizePhone(c.phone);
  const url = labelUrl(token);
  const manual = cleanUrl(m.manual_url);   // belt and braces: only an http(s) link can ever become a clickable href
  const prolong = prolongMessage({ number: m.number, until: a.until || '', name: '' });
  const canRing = await api.public.helpAvailable().catch(() => false);      // only while a mechanic has taken calls on

  return {
    title: m.number,
    html: html`<div class="stack">
      <div class="hero ${a.state}">
        ${isJpegDataUrl(m.image) ? html`<img class="pub-photo" src="${m.image}" alt="Bild på ${m.number}" style="margin-bottom:12px">` : modelPic(m.model, { alt: m.model, wide: true })}
        <div class="muted">${m.manufacturer ? m.manufacturer + ' · ' : ''}${m.model}</div>
        <div class="num">${m.number}</div>
        ${m.name ? html`<div class="muted">${m.name}</div>` : ''}
        <div class="spacer"></div>${stateBadge(a)}
        ${a.state !== 'ledig' && a.until && !bookedAfter(a) ? html`<p class="muted" style="margin-top:12px">Ledig igen ${fmtDate(a.until)}</p>` : ''}
        ${a.inspecting ? html`<p class="muted" style="margin-top:12px">Kontrolleras efter återlämning</p>` : ''}
        ${a.next_start && a.state === 'ledig' ? html`<p class="muted" style="margin-top:12px">Nästa bokning börjar ${fmtDate(a.next_start)}</p>` : ''}
      </div>

      <div class="act-panel">
        ${canRing ? html`<button class="btn primary big act-main" data-act="ring">${icon('phone', 20)} Ring en mekaniker</button>` : ''}
        ${a.state !== 'ledig' && a.state !== 'reserverad' && !a.inspecting ? html`<button class="btn primary big act-main" data-act="prolong">${icon('calendar', 20)} Förläng hyran</button>` : ''}
        <div class="actions-big">
        ${phone ? html`<a class="btn big" href="${telLink(phone)}" data-native="1">${icon('phone', 20)} Ring ${c.name || ''}</a>` : ''}
        ${m.manual_model ? html`<a class="btn big" href="#/manual/${encodeURIComponent(m.manual_model)}">${icon('book', 20)} Manual</a>` : manual ? html`<a class="btn big" href="${manual}" target="_blank" rel="noopener noreferrer" data-native="1">${icon('book', 20)} Manual</a>` : ''}
        ${(Array.isArray(m.documents) ? m.documents : []).map((d) => html`<a class="btn big" href="#/manual/${encodeURIComponent(d.code)}">${icon('book', 20)} ${String(d.title)}</a>`)}
        <button class="btn big" data-act="share">${icon('share', 20)} Dela</button>
        </div>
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
      <div class="row wrap muted" style="justify-content:center"><a href="#/login">Personal: logga in</a></div>
    </div>`,
    mount(root) {
      delegate(root, {
        ring: async () => { const { openHelpCall } = await import('../help-call.js'); await openHelpCall({ api, token, machine: { number: m.number }, contact: c }); },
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
