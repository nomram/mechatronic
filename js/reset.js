// Password reset page: the link in the email lands here with a one-time recovery session in the address (#access_token=...).
// The person chooses a new password; nothing else is possible with that session. The address is wiped from history afterwards.
import { config } from './config.js';
import { html, asHtml, esc } from './util.js';

const app = document.getElementById('app');
const show = (h) => { app.innerHTML = asHtml(h); };

(async function main() {
  if (!config.supabaseUrl || !window.supabase) {
    return show(html`<div class="box stack"><h1>Inte tillgängligt</h1><p class="muted">Lösenordsåterställning finns bara när appen är ansluten till sin databas.</p><a class="btn" href="./">Till startsidan</a></div>`);
  }
  const sb = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, { auth: { persistSession: false, detectSessionInUrl: false } });
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  const access = p.get('access_token'); const refresh = p.get('refresh_token');
  const invite = p.get('type') === 'invite'; const oldLink = p.get('error_code') === 'otp_expired';
  history.replaceState(null, '', location.pathname);        // the tokens never stay in the address bar or the history
  if (!access || !refresh) return show(html`<div class="box stack"><h1>${oldLink ? 'Länken har gått ut' : 'Länken fungerar inte'}</h1><p class="muted">${oldLink ? 'Länken har gått ut eller har redan använts (vissa mejlprogram öppnar länken i förväg). Be en administratör skicka en ny inbjudan, eller begär en ny länk från inloggningssidan.' : 'Länken är ogiltig eller har redan använts. Begär en ny från inloggningssidan.'}</p><a class="btn" href="./#/login">Till inloggningen</a></div>`);
  const { error } = await sb.auth.setSession({ access_token: access, refresh_token: refresh });
  if (error) return show(html`<div class="box stack"><h1>Länken har gått ut</h1><p class="muted">Begär en ny länk från inloggningssidan.</p><a class="btn" href="./#/login">Till inloggningen</a></div>`);

  show(html`<div class="box stack"><h1 style="font-size:22px">${invite ? 'Välkommen! Välj ditt lösenord' : 'Välj nytt lösenord'}</h1><div id="m" class="banner err hidden" role="alert"></div>
    <form id="f" class="stack" style="gap:14px"><label class="field"><span>Nytt lösenord (minst 12 tecken)</span><input type="password" name="a" autocomplete="new-password" minlength="12" required autofocus></label>
    <label class="field"><span>Upprepa lösenordet</span><input type="password" name="b" autocomplete="new-password" minlength="12" required></label>
    <button class="btn primary big block" type="submit">Spara lösenord</button></form></div>`);
  const m = document.getElementById('m');
  document.getElementById('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = e.target.elements.a.value; const b = e.target.elements.b.value;
    const err = (t) => { m.textContent = t; m.classList.remove('hidden'); };
    if (a.length < 12) return err('Lösenordet måste vara minst 12 tecken.');
    if (a !== b) return err('Lösenorden är inte lika.');
    const r = await sb.auth.updateUser({ password: a });
    if (r.error) return err('Lösenordet kunde inte sparas. Välj ett längre eller mer ovanligt lösenord.');
    await sb.auth.signOut();
    show(html`<div class="box stack"><h1 style="font-size:22px">Klart</h1><p class="muted">Ditt lösenord är ändrat. Logga in med det nya.</p><a class="btn primary big block" href="./#/login">Logga in</a></div>`);
  });
})().catch((e) => show(html`<div class="box"><h1>Något gick fel</h1><p class="muted">${esc(e && e.message)}</p></div>`));
