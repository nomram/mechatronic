// Admin: people and roles, machine models, workshops, settings, and mail to subscribers. Everything here is enforced by
// the database / Edge Functions too - an admin screen shown to a non-admin would still get "forbidden" from the server.
import { html, delegate, $, formField } from '../util.js';
import { icon, openDialog, confirmDialog, toast } from '../ui.js';
import { fmtDate, modelPic } from '../util.js';
import { openManualUpload } from '../manual-upload.js';
import { normalizeModelCode } from '../../modules/machine-number.js';

const TABS = [['', 'Användare'], ['modeller', 'Modeller'], ['verkstader', 'Verkstäder'], ['installningar', 'Inställningar'], ['ai', 'AI'], ['utskick', 'Utskick']];
const ROLE = { pending: 'Väntar', mechanic: 'Mekaniker', admin: 'Administratör', user: 'Kund' };

export async function render(ctx) {
  const tab = ctx.parts[1] || '';
  const view = { '': usersTab, modeller: modelsTab, verkstader: workshopsTab, installningar: settingsTab, ai: aiTab, utskick: mailTab }[tab] || usersTab;
  const inner = await view(ctx);
  return {
    title: 'Admin',
    html: html`<div class="stack"><h1>Admin</h1>
      <nav class="tabs">${TABS.map(([k, l]) => html`<a href="#/admin${k ? '/' + k : ''}" aria-current="${tab === k ? 'page' : 'false'}">${l}</a>`)}</nav>${inner.html}</div>`,
    mount: inner.mount,
  };
}

async function usersTab(ctx) {
  const { api } = ctx;
  const users = await api.users.list();
  return {
    html: html`<div class="stack">
      <div class="row"><div class="grow muted">Roller: <b>Kund</b> ser bara om maskiner är lediga, kan begära offert eller boka och följa sina bokningar (en <b>partner</b> är en kund med fler assistentfrågor och, senare, egna priser), <b>Mekaniker</b> ser och arbetar med hela maskinparken, <b>Administratör</b> kan dessutom hantera maskiner, användare och inställningar och läsa granskningsloggen. Ingen kan ändra granskningsloggen.</div>
        <button class="btn primary" data-act="invite">${icon('add', 18)} Bjud in</button></div>
      <div class="card scroll-x"><table class="t t-cards"><thead><tr><th>Namn</th><th>E-post</th><th>Roll</th><th>Status</th><th></th></tr></thead><tbody>
        ${users.map((u) => html`<tr><td data-l="Namn">${u.display_name || ''}${u.id === ctx.user.id ? html` <span class="badge">du</span>` : ''} <button class="btn text sm" data-act="rename" data-id="${u.id}" aria-label="${u.display_name ? `Ändra namnet ${u.display_name}` : `Lägg till namn för ${u.email}`}">${u.display_name ? 'Ändra' : 'Lägg till namn'}</button></td><td data-l="E-post">${u.email}</td>
          <td data-l="Roll"><select data-act-change="role" data-id="${u.id}" ${u.id === ctx.user.id ? 'disabled' : ''}>${Object.entries(ROLE).map(([k, l]) => html`<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`)}</select></td>
          <td data-l="Status">${u.active ? html`<span class="badge ok">Aktiv</span>` : html`<span class="badge danger">Inaktiv</span>`}${u.role === 'user' ? html` <label class="check" style="display:inline-flex"><input type="checkbox" data-act-change="partner" data-id="${u.id}" ${u.partner ? 'checked' : ''}> Partner</label>` : ''}</td>
          <td class="t-actions" style="text-align:right;white-space:nowrap"><button class="btn text" data-act="reset" data-id="${u.id}">Skicka lösenordslänk</button>
            ${u.id !== ctx.user.id ? html`<button class="btn text" data-act="toggle" data-id="${u.id}" data-active="${u.active}">${u.active ? 'Inaktivera' : 'Aktivera'}</button>` : ''}</td></tr>`)}
      </tbody></table></div></div>`,
    mount(root) {
      const act = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); ctx.refresh(); } };
      root.addEventListener('change', (e) => { const pe = e.target.closest('[data-act-change="partner"]'); if (pe) { act(() => api.users.setPartner(pe.dataset.id, pe.checked), pe.checked ? 'Markerad som partner' : 'Inte längre partner'); return; } const el = e.target.closest('[data-act-change="role"]'); if (!el) return; const u = users.find((x) => x.id === el.dataset.id); act(() => api.users.setRole(el.dataset.id, el.value, u.active), 'Rollen är ändrad'); });
      delegate(root, {
        invite: async () => {
          await openDialog({
            body: html`<h2>Bjud in användare</h2><p class="muted">Personen får ett mejl med en länk för att välja sitt eget lösenord.</p>
              <form class="stack" style="gap:14px"><label class="field"><span>E-post</span><input type="email" name="email" required autofocus></label>
                <label class="field"><span>Namn</span><input type="text" name="display_name" maxlength="60"></label>
                <label class="field"><span>Roll</span><select name="role"><option value="mechanic">Mekaniker</option><option value="admin">Administratör</option><option value="user">Kund</option></select></label>
                <label class="check"><input type="checkbox" name="partner"> Partner (bara för kunder)</label>
                <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Skicka inbjudan</button></div></form>`,
            onSubmit: async (form, c) => { await api.users.invite(formField(form)); toast('Inbjudan skickad'); c.close(); ctx.refresh(); },
          });
        },
        rename: async (el) => {
          const u = users.find((x) => x.id === el.dataset.id);
          await openDialog({
            body: html`<h2>${u.display_name ? 'Ändra namn' : 'Lägg till namn'}</h2><p class="muted">${u.email}. Namnet syns för kollegor på signaturer, bokningar och meddelanden, även på det som redan är gjort. Ändringen sparas i granskningsloggen.</p>
              <form class="stack" style="gap:14px"><label class="field"><span>Namn</span><input type="text" name="display_name" maxlength="60" value="${u.display_name || ''}" autocomplete="off" required autofocus></label>
                <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
            onSubmit: async (form, c) => {
              try { await api.users.setName(u.id, form.elements.display_name.value); toast('Namnet är sparat'); c.close(); ctx.refresh(); }
              catch (err) { toast(err.message, { error: true }); }
            },
          });
        },
        reset: (el) => act(() => api.users.reset(el.dataset.id), 'Länk för nytt lösenord skickad'),
        toggle: async (el) => {
          const u = users.find((x) => x.id === el.dataset.id);
          if (u.active && !(await confirmDialog({ title: `Inaktivera ${u.email}?`, text: 'Personen kan inte längre logga in. Inget raderas.', ok: 'Inaktivera', danger: true }))) return;
          act(() => api.users.setRole(u.id, u.role, !u.active), u.active ? 'Inaktiverad' : 'Aktiverad');
        },
      });
    },
  };
}

async function modelsTab(ctx) {
  const { api } = ctx;
  const models = await api.models.list();
  const dlg = async (m) => {
    const docs = m ? await api.documents.list(m.code).catch(() => []) : [];
    await openDialog({
      body: html`<h2>${m ? m.code : 'Ny modell'}</h2>
        <form class="stack" style="gap:14px"><label class="field"><span>Modellkod (t.ex. IC325 - används i maskinnumret)</span><input type="text" name="code" maxlength="30" value="${m ? m.code : ''}" ${m ? 'readonly' : ''} required autofocus></label>
          <label class="field"><span>Namn</span><input type="text" name="name" maxlength="80" value="${m ? m.name : ''}"></label>
          <label class="field"><span>Tillverkare</span><input type="text" name="manufacturer" maxlength="80" value="${m ? m.manufacturer : ''}"></label>
          <label class="field"><span>Extern länk till manual (https://..., valfritt)</span><input type="url" name="manual_url" maxlength="2000" value="${m ? m.manual_url || '' : ''}"></label>
          ${m ? html`<h3 style="margin-top:8px">Manual i appen</h3><p class="muted" style="margin:0">Ladda upp PDF-filen här: den läses, skannade sidor OCR-läses, allt krypteras och publiceras till GitHub (eller sparas som utkast/ZIP). Nyckeln registreras automatiskt. Fälten nedan är för manuell hantering (<code>node scripts/encrypt-manual.mjs</code>).</p>
          <div><button type="button" class="btn" data-act="upload">${icon('add', 18)} Ladda upp manual (PDF)…</button></div>
          <label class="field"><span>Mapp</span><input type="text" name="manual_path" maxlength="60" value="${m.manual_path || 'manuals/' + m.code}"></label>
          <label class="field"><span>Nyckel (lämna tom för att behålla)</span><input type="password" name="manual_key" maxlength="60" autocomplete="off" placeholder="${m.manual_path ? '•••• sparad' : ''}"></label>
          <label class="check"><input type="checkbox" name="manual_public" ${m.manual_public ? 'checked' : ''}> Offentlig: kunder som skannar QR-koden får öppna manualen</label>
          <h3 style="margin-top:8px">Fler dokument</h3><p class="muted" style="margin:0">Reservdelslista, el- och hydraulschema, fjärrstyrning m.m. Varje dokument blir en egen knapp på alla ${m.code}-maskiner. Ladda upp med samma steg som manualen.</p>
          ${docs.length ? html`<div class="list">${docs.map((d) => html`<div><div class="grow"><b>${d.title}</b><div class="muted">${d.code}${d.is_public ? ' · offentlig' : ''}</div></div><button type="button" class="btn text" data-act="docremove" data-c="${d.code}">Ta bort</button></div>`)}</div>` : ''}
          <div class="row wrap" style="align-items:end"><label class="field"><span>Kod efter ${m.code}-</span><input type="text" name="doc_code" maxlength="12" placeholder="SPARE"></label><label class="field grow"><span>Rubrik</span><input type="text" name="doc_title" maxlength="80" placeholder="Reservdelslista"></label><button type="button" class="btn" data-act="docupload">${icon('add', 18)} Ladda upp (PDF)…</button></div>` : html`<p class="muted" style="margin:0">Spara modellen först - öppna den sedan för att ladda upp en manual.</p>`}
          <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
      on: {
        upload: async (el, e, c) => { const r = await openManualUpload(ctx, m); if (r && r.published) { c.close(); ctx.refresh(); } },
        docupload: async (el, e, c) => {
          const form = el.closest('form'); const suffix = String(form.elements.doc_code.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); const title = String(form.elements.doc_title.value || '').trim();
          if (!suffix || !title) { toast('Ange en kod och en rubrik för dokumentet.', { error: true }); return; }
          const code = `${m.code}-${suffix}`; if (code.length > 30) { toast('Koden blir för lång - korta ner den.', { error: true }); return; }
          const r = await openManualUpload(ctx, { code, name: title, docOf: m.code, manual_public: false, position: docs.length + 1 }); if (r && r.published) { c.close(); ctx.refresh(); }
        },
        docremove: async (el, e, c) => {
          if (!(await confirmDialog({ title: 'Ta bort dokumentet?', text: 'Knappen försvinner från maskinerna. Filerna och nyckeln finns kvar och dokumentet kan läggas upp igen med samma kod.', ok: 'Ta bort', danger: true }))) return;
          try { await api.documents.archive(el.dataset.c); toast('Dokumentet är borttaget'); c.close(); ctx.refresh(); } catch (err) { toast(err.message, { error: true }); }
        },
      },
      onSubmit: async (form, c) => {
        const f = formField(form);
        // saving writes over the model with the same code: "Ny modell" must not do that to one that exists
        const taken = !m && models.find((x) => x.code === normalizeModelCode(f.code));
        if (taken) { toast(`Modellen ${taken.code} finns redan. Stäng och välj Ändra på den.`, { error: true, ms: 7000 }); return; }
        await api.models.save(f);
        if (m && (f.manual_key || f.manual_path !== (m.manual_path || '') || !!f.manual_public !== !!m.manual_public) && f.manual_path) {
          await api.manuals.set({ model: m.code, key: f.manual_key, path: f.manual_path, isPublic: !!f.manual_public });
        }
        toast('Sparat'); c.close(); ctx.refresh();
      },
    });
  };
  return {
    html: html`<div class="stack"><div class="row"><div class="grow muted">Modellkoden ingår i maskinnumret (IC325-1, IC325-2 ...). Manuallänken visas för kunder på QR-sidan.</div><button class="btn primary" data-act="add">${icon('add', 18)} Ny modell</button></div>
      <div class="card"><div class="list">${models.map((m) => html`<div>${modelPic(m.code, { size: 48 })}<div class="grow"><b>${m.code}</b> ${m.name !== m.code ? m.name : ''}<div class="muted">${m.manufacturer || '-'} ${m.manual_url ? '· manual' : ''}</div></div><button class="btn" data-act="edit" data-c="${m.code}">Ändra</button></div>`)}</div></div></div>`,
    mount(root) { delegate(root, { add: () => dlg(null), edit: (el) => dlg(models.find((x) => x.code === el.dataset.c)) }); },
  };
}

async function workshopsTab(ctx) {
  const { api } = ctx;
  const ws = await api.workshops.list();
  return {
    html: html`<div class="stack"><div class="row"><div class="grow muted">Maskinerna hör till en mekanisk verkstad.</div><button class="btn primary" data-act="add">${icon('add', 18)} Ny verkstad</button></div>
      <div class="card"><div class="list">${ws.map((w) => html`<div><div class="grow"><b>${w.name}</b><div class="muted">Skapad ${fmtDate(w.created_at)}</div></div></div>`)}</div></div></div>`,
    mount(root) {
      delegate(root, { add: async () => {
        await openDialog({
          body: html`<h2>Ny verkstad</h2><form class="stack" style="gap:14px"><label class="field"><span>Namn</span><input type="text" name="name" maxlength="80" required autofocus></label>
            <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Skapa</button></div></form>`,
          onSubmit: async (form, c) => { await api.workshops.save(formField(form)); toast('Verkstad skapad'); c.close(); ctx.refresh(); },
        });
      } });
    },
  };
}

async function settingsTab(ctx) {
  const { api } = ctx;
  const s = await api.settings.get();
  return {
    html: html`<form id="sf" class="stack card" style="gap:16px;max-width:640px">
      <h2>Kontakt på QR-sidan</h2><p class="muted">Det här ser kunderna när de skannar en kod. Uppgifterna sparas i databasen, inte i koden.</p>
      <label class="field"><span>Namn</span><input type="text" name="contact_name" maxlength="120" value="${s.contact_name || ''}"></label>
      <div class="row wrap"><label class="field grow"><span>Telefon (även för SMS)</span><input type="tel" name="contact_phone" maxlength="40" value="${s.contact_phone || ''}"></label>
        <label class="field grow"><span>E-post</span><input type="email" name="contact_email" maxlength="254" value="${s.contact_email || ''}"></label></div>
      <h2>Beställning av delar</h2><p class="muted">Mekaniker lägger delar i en beställningslista (från en besiktning eller översikten). <b>Skicka beställning</b> öppnar ett färdigt e-postmeddelande till adressen nedan i deras eget e-postprogram - appen skickar inget själv.</p>
      <div class="row wrap"><label class="field grow"><span>Leverantörens e-post</span><input type="email" name="order_email" maxlength="254" value="${s.order_email || ''}" placeholder="order@leverantor.se"></label>
        <label class="field grow"><span>Företagsnamn i beställningen</span><input type="text" name="order_company" maxlength="120" value="${s.order_company || ''}"></label></div>
      <div class="row wrap"><label class="field grow"><span>Lagrets e-post (för <b>Skicka till lagret</b>)</span><input type="email" name="stock_email" maxlength="254" value="${s.stock_email || ''}" placeholder="lager@foretaget.se"></label></div>
      <p class="muted">Med <b>Skicka till lagret</b> skickar appen beställningen som e-post till adressen ovan (från appens egen e-postadress; svar går till mekanikern) och skickar en SMS-bekräftelse till mekanikerns sparade mobilnummer.</p>
      <h2>Delar i lagret</h2><p class="muted">Mekaniker kan söka artiklar och se lagersaldo. Här väljer du om de också får se <b>var i lagret</b> artikeln står (hyllplats). Administratörer ser alltid hyllplatsen.</p>
      <label class="check"><input type="checkbox" name="mechanics_see_location" ${s.mechanics_see_location === false ? '' : 'checked'}> Mekaniker får se var artiklarna finns i lagret</label>
      <h2>Tillverkare som inte visas</h2><p class="muted">Artiklar från dessa tillverkare finns kvar i lagerappen men visas inte under Delar, i sökningen eller för assistenten. Ett namn per rad; det räcker att namnet <i>börjar</i> så (versaler spelar ingen roll), t.ex. <code>heidelberg</code> döljer "Heidelberg Materials". Länken till lagerappen (Visma) visas bara för administratörer.</p>
      <label class="field"><span>Dolda tillverkare</span><textarea name="hidden_manufacturers" rows="4" maxlength="800">${(Array.isArray(s.hidden_manufacturers) ? s.hidden_manufacturers : []).join('\n')}</textarea></label>
      <h2>Kunder</h2><p class="muted">Efter en uthyrning är maskinen <b>reserverad</b> för kontroll så här många arbetsdagar (lör och sön räknas inte). En mekaniker kan korta eller förlänga per maskin, eller markera maskinen som kontrollerad direkt.</p>
      <label class="field" style="max-width:240px"><span>Arbetsdagar för kontroll efter uthyrning</span><input type="number" name="inspection_buffer_days" min="0" max="30" value="${s.inspection_buffer_days ?? 3}"></label>
      <div class="row wrap"><label class="field grow"><span>Assistentfrågor per dag: kund</span><input type="number" name="customer_assistant_limit" min="0" max="200" value="${s.customer_assistant_limit ?? 5}"></label>
        <label class="field grow"><span>... partner</span><input type="number" name="partner_assistant_limit" min="0" max="200" value="${s.partner_assistant_limit ?? 10}"></label></div>
      <label class="check"><input type="checkbox" name="request_sms" ${s.request_sms === true ? 'checked' : ''}> SMS till administratörer när en offert- eller bokningsförfrågan kommer in (kräver mobilnummer och SMS-mallar nedan)</label>
      <label class="check"><input type="checkbox" name="customer_full_removal" ${s.customer_full_removal === true ? 'checked' : ''}> <span><b>Full borttagning:</b> när en kund tar bort sitt konto raderas även hens gamla förfrågningar. Av (standard): de finns kvar utan namn och kontaktuppgifter, för bokföringen.</span></label>
      <h2>Tillåtna länder</h2><p class="muted">Inloggning, lösenordsåterställning och utskick är bara tillåtna från dessa länder (landskoder med komma). Tomt = inga begränsningar. Standard: SE, NO, DK, FI. Landet slås upp i färdiga adressintervall (RIPE) och adressen sparas aldrig; länder utanför SE, NO, DK, FI kräver nya intervall (scripts/build-country-ranges.mjs).</p>
      <label class="field"><span>Landskoder</span><input type="text" name="allowed_countries" value="${(s.allowed_countries || []).join(', ')}" maxlength="80"></label>
      <h2>SMS via e-post (valfritt)</h2><p class="muted">Vissa operatörer levererar e-post till <i>nummer@deras-gateway</i> som SMS. Det beror på mottagarens operatör och fungerar inte alltid - testa först. En mall per rad, t.ex. <code>{national}@gateway.exempel.se</code> (platshållare: {national}, {e164}, {msisdn}).</p>
      <label class="field"><span>Mallar</span><textarea name="sms_gateways" rows="3" maxlength="600">${(s.sms_gateways || []).join('\n')}</textarea></label>
      <div class="row save-bar"><button class="btn primary big" type="submit">Spara inställningar</button></div></form>`,
    mount(root) {
      $('#sf', root).addEventListener('submit', async (e) => { e.preventDefault(); try { await api.settings.save(formField(e.target)); toast('Inställningarna är sparade'); } catch (err) { toast(err.message, { error: true }); } });
    },
  };
}

async function mailTab(ctx) {
  const { api } = ctx;
  return {
    html: html`<form id="mf" class="stack card" style="gap:16px;max-width:640px"><h2>Meddela prenumeranter</h2>
      <p class="muted">Skickar ett mejl till alla som har bekräftat sin prenumeration (max 200 per utskick). Varje mejl har en länk för att avsluta. Avsändaren är det Gmail-konto som är inställt för tjänsten.</p>
      <label class="field"><span>Ämne</span><input type="text" name="subject" maxlength="150" required></label>
      <label class="field"><span>Meddelande</span><textarea name="text" rows="7" maxlength="5000" required></textarea></label>
      <div class="row"><button class="btn primary" type="submit">Skicka</button></div></form>
      <form id="smf" class="stack card" style="gap:16px;max-width:640px;margin-top:16px"><h2>SMS till personalen</h2>
      <p class="muted">Skickar ett kort SMS (max 160 tecken) till alla i personalen som har lagt in sitt mobilnummer och tackat ja (Mitt mobilnummer i kontomenyn). Det går via e-post till operatörens gateway, så mottagarna kan inte svara och ser avsändarens e-postadress. Leverans kan inte garanteras.</p>
      <label class="field"><span>Meddelande</span><textarea name="text" rows="3" maxlength="160" required></textarea></label>
      <div class="row"><button class="btn primary" type="submit">Skicka SMS</button></div></form>`,
    mount(root) {
      $('#smf', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!(await confirmDialog({ title: 'Skicka SMS?', text: 'Meddelandet skickas till alla i personalen som tackat ja till SMS och kan inte tas tillbaka.', ok: 'Skicka' }))) return;
        try { const r = await api.mail.smsStaff(formField(e.target).text); toast(`Skickat till ${r.sent} personer`); e.target.reset(); } catch (err) { toast(err.message, { error: true }); }
      });
      $('#mf', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = formField(e.target);
        if (!(await confirmDialog({ title: 'Skicka utskicket?', text: 'Mejlet skickas till alla bekräftade prenumeranter och kan inte tas tillbaka.', ok: 'Skicka' }))) return;
        try { const r = await api.mail.broadcast(v.subject, v.text); toast(`Skickat till ${r.sent} mottagare`); e.target.reset(); } catch (err) { toast(err.message, { error: true }); }
      });
    },
  };
}

async function aiTab(ctx) {
  const { api } = ctx;
  let keys = []; try { keys = await api.assistant.keys.list(); } catch { /* demo mode has none */ }
  return {
    html: html`<div class="stack" style="max-width:640px">
      <div class="card"><h2>Delad Groq-nyckel</h2>
        <p class="muted">Med en delad nyckel kan alla mekaniker använda assistenten utan att skaffa en egen. Nyckeln sparas i databasen och kan <b>aldrig läsas ut igen</b> - inte ens av administratörer - bara användas av servern. Gratisnivån räcker långt: assistenten begränsar svarens längd, tillåter bara utvalda modeller och max 40 frågor per person och timme. Hämta en nyckel på console.groq.com.</p>
        ${keys.length ? html`<div class="list">${keys.map((k) => html`<div><div class="grow"><b>${k.label || 'Nyckel'}</b><div class="muted">slutar på ${k.last4} · lades in ${fmtDate(k.created_at)}</div></div><button class="btn danger" data-act="rm" data-id="${k.id}">Ta bort</button></div>`)}</div>` : html`<p class="muted">Ingen delad nyckel är inlagd.</p>`}
        <form id="kf" class="stack" style="gap:12px;margin-top:12px"><label class="field"><span>Namn (valfritt)</span><input type="text" name="label" maxlength="40" placeholder="t.ex. Verkstaden"></label>
          <label class="field"><span>Groq-nyckel</span><input type="password" name="key" maxlength="200" placeholder="gsk_…" autocomplete="off" required></label>
          <div class="row"><button class="btn primary" type="submit">Lägg till nyckel</button></div></form></div>
      <p class="muted">Du kan lägga in flera nycklar som reserv: om den första når gratisgränsen provas nästa.</p></div>`,
    mount(root) {
      $('#kf', root).addEventListener('submit', async (e) => {
        e.preventDefault(); const v = formField(e.target);
        try { await api.assistant.keys.add(v.label, v.key); toast('Nyckeln är sparad'); ctx.refresh(); } catch (err) { toast(err.message, { error: true }); }
      });
      delegate(root, { rm: async (el) => {
        if (!(await confirmDialog({ title: 'Ta bort nyckeln?', text: 'Assistenten slutar fungera för alla om det var den enda.', ok: 'Ta bort', danger: true }))) return;
        try { await api.assistant.keys.remove(Number(el.dataset.id)); toast('Nyckeln är borttagen'); ctx.refresh(); } catch (err) { toast(err.message, { error: true }); }
      } });
    },
  };
}
