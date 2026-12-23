// Login: e-post + lösenord, "kom ihåg mig", drag-to-verify after failed attempts, password reset.
import { html, raw, asHtml, delegate, $, formField } from '../util.js';
import { armIdleLock } from '../idle-lock.js';
import { icon, logoMark, openDialog, toast } from '../ui.js';
import { sliderHtml, mountSlider } from '../slider.js';

export async function render(ctx) {
  const { api } = ctx;
  if (ctx.isStaff) { queueMicrotask(() => ctx.go('#/')); return html`<div></div>`; }
  const pendingUser = ctx.user && ctx.user.role === 'pending';

  const body = pendingUser ? html`
    <div class="auth"><div class="box stack" style="text-align:center">
      <h1>Väntar på godkännande</h1>
      <p class="muted">Ditt konto är skapat men har ingen roll än. En administratör behöver ge dig behörighet.</p>
      <button class="btn block" data-act="logout">Logga ut</button>
    </div></div>` : html`
    <div class="auth"><div class="box">
      <div class="stack">
        <div style="text-align:center"><span class="logo-wrap">${logoMark(56, { draw: true })}</span>
        <h1 style="margin-top:14px;font-size:22px">Logga in</h1><div class="muted">${ctx.config.appName}</div></div>
        ${api.mode === 'local' ? html`<div class="banner">${api.label}<br>Demokonton: <b>admin@demo.local</b> eller <b>mekaniker@demo.local</b>, lösenord <b>demo</b>.</div>` : ''}
        ${sessionStorage.getItem('mp_idled') ? html`<div class="banner">Du loggades ut efter en månad utan aktivitet.</div>` : ''}
        <div id="msg" class="banner err hidden" role="alert"></div>
        <form id="f" class="stack" style="gap:14px" autocomplete="on" novalidate>
          <label class="field"><span>E-post</span><input type="email" name="email" autocomplete="username" inputmode="email" required autofocus></label>
          <label class="field"><span>Lösenord</span><input type="password" name="password" autocomplete="current-password" required></label>
          <div id="sliderBox" class="hidden">${sliderHtml()}</div>
          <label class="check"><input type="checkbox" name="remember"> Kom ihåg mig (min egen telefon eller dator)</label>
          <div class="muted small">Delad dator eller surfplatta? Kryssa inte i: då loggas du ut när fliken stängs, eller efter en månad utan aktivitet.</div>
          <button class="btn primary big block" type="submit" id="go">Logga in</button>
        </form>
        <button class="btn text block" data-act="forgot">Glömt lösenordet?</button>
        <a class="btn text block" href="#/">Tillbaka</a>
        <div class="muted small" style="text-align:center"><a class="tap-link" href="#/villkor">Villkor och personuppgifter</a></div>
        <div class="muted small" style="text-align:center">Går det inte att logga in alls? <a class="tap-link" href="#/nodlage">Nödläge (läsa från säkerhetskopia)</a></div>
      </div>
    </div></div>`;

  return {
    title: 'Logga in',
    html: body,
    mount(root) {
      delegate(root, {
        logout: async () => { await api.auth.logout(); ctx.go('#/login'); },
        forgot: async () => {
          await openDialog({
            body: html`<h2>Återställ lösenord</h2><p class="muted">Skriv din e-postadress. Finns ett konto skickas en länk för att välja nytt lösenord. Du får samma svar oavsett, så ingen kan se vilka adresser som har konton.</p>
              <form class="stack" id="rf"><label class="field"><span>E-post</span><input type="email" name="email" autocomplete="email" required autofocus></label>
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Skicka länk</button></div></form>`,
            onSubmit: async (form, c) => { await api.auth.reset(formField(form).email); toast('Om adressen har ett konto är en länk på väg.'); c.close(); },
          });
        },
      });
      if (pendingUser) return;

      const form = $('#f', root); const msg = $('#msg', root); const btn = $('#go', root);
      const box = $('#sliderBox', root);
      const slider = mountSlider($('#slider', root));
      let challenge = null;
      const show = (t, kind = 'err') => { msg.className = `banner ${kind}`; msg.textContent = t; };
      const needSlider = (c) => { box.classList.remove('hidden'); challenge = c || challenge; slider.reset(challenge); };
      const emailInput = form.elements.email;
      emailInput.addEventListener('change', async () => {            // ask the server whether this account already needs the slider
        const s = await api.auth.status(emailInput.value.trim()).catch(() => null);
        if (s && s.locked) show(`För många försök. Vänta ${Math.ceil(s.retryAfterSec / 60)} min.`);
        else if (s && s.needsSlider) needSlider(s.challenge);
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        msg.classList.add('hidden');
        const f = formField(form);
        if (!f.email || !f.password) return show('Fyll i e-post och lösenord.');
        if (!box.classList.contains('hidden') && !slider.done()) return show('Dra reglaget först.');
        btn.disabled = true; btn.textContent = 'Loggar in…';
        const wait = loginWait(form.closest('.box') || form);
        let arriving = false;                                         // true once the check mark has played: the app page replaces this one, so the form must NOT come back
        try {
          const u = await api.auth.login({ email: f.email.trim(), password: f.password, remember: f.remember, challenge, trace: slider.trace() });
          form.elements.password.value = '';
          if (!u) { const e = new Error('Inloggningen gick igenom men din profil kunde inte läsas. Försök igen om en stund, eller kontakta en administratör.'); e.code = 'profile'; throw e; }
          armIdleLock(!f.remember); sessionStorage.removeItem('mp_idled');
          const back = sessionStorage.getItem('mp_return'); sessionStorage.removeItem('mp_return');
          try { sessionStorage.setItem('mp_welcome', '1'); } catch { /* the arrival animation is a courtesy */ }
          await wait.success(firstName(u));                       // the check mark and "welcome" while the first pages are fetched in the background
          arriving = true;
          // the box stays lifted away (no flash of the form with the typed e-mail) until the app has replaced this page; if that somehow does
          // not happen within 10 s the form comes back, so nobody is left looking at an empty screen
          setTimeout(() => { if (form.isConnected) { wait.stop(); btn.disabled = false; btn.textContent = 'Logga in'; show('Det tog för lång tid att öppna appen. Försök logga in igen.', 'warn'); } }, 10000);
          ctx.go(u.role === 'pending' ? '#/login' : (back && back.startsWith('#/') ? back : '#/'));
        } catch (err) {
          wait.stop();
          form.elements.password.value = '';
          if (err.code === 'slider') { const solved = slider.done(); needSlider(err.challenge); show(solved ? 'Det tog lite för lång tid. Dra reglaget en gång till och logga in.' : err.message, 'warn'); }
          else if (err.code === 'invalid') { show(err.message); if (err.needsSlider) needSlider(err.challenge); }
          else if (err.code === 'locked') show(`${err.message}${err.retryAfterSec ? ` (${Math.ceil(err.retryAfterSec / 60)} min)` : ''}`);
          else show(err.message || 'Inloggningen misslyckades.');
        } finally { if (!arriving) { wait.stop(); btn.disabled = false; btn.textContent = 'Logga in'; } }
      });
    },
  };
}

/**
 * After pressing "Logga in": the Maskinpark mark breathes inside a turning ring while short, honest status lines rotate (what happens next).
 * When the server says yes the ring closes into green, a disc with a check mark pops in (ripple and a few sparks), the line turns into
 * "Välkommen, <first name>!", and the box lifts away. The app then arrives in stages (see body.welcome in the css). It also warms up the
 * first pages so the app opens quickly. Reduced-motion users get the same words without movement.
 */
function loginWait(box) {
  const steps = ['Kontrollerar uppgifterna…', 'Skapar en säker anslutning…', 'Hämtar din maskinpark…'];
  const el = document.createElement('div');
  el.className = 'login-wait'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
  const colors = ['#16a34a', '#ffa43a', '#4f93ff', '#16a34a', '#ffa43a', '#4f93ff', '#16a34a', '#ffa43a'];
  el.innerHTML = `<div class="lw-stage"><svg class="lw-ring" viewBox="0 0 80 80" aria-hidden="true"><circle class="lw-track" cx="40" cy="40" r="35"/><circle class="lw-arc" cx="40" cy="40" r="35"/><circle class="lw-seal" cx="40" cy="40" r="35"/><circle class="lw-disc" cx="40" cy="40" r="33"/><circle class="lw-ripple" cx="40" cy="40" r="35"/><path class="lw-check" pathLength="100" d="M27 41.500l9 9 18-20"/></svg><span class="lw-logo">${asHtml(logoMark(52))}</span><span class="lw-dots" aria-hidden="true">${colors.map((c, n) => `<i style="--a:${n * 45}deg;--c:${c}"></i>`).join('')}</span></div><div class="lw-text"></div><div class="lw-bar"><i></i></div>`;
  const text = el.querySelector('.lw-text'); text.textContent = steps[0];
  box.classList.add('is-waiting'); box.appendChild(el);
  let i = 0; const timer = setInterval(() => { i = Math.min(i + 1, steps.length - 1); text.textContent = steps[i]; text.classList.remove('swap'); void text.offsetWidth; text.classList.add('swap'); }, 1100);
  import('../prefetch.js').then((m) => m.warmApp()).catch(() => {});
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let done = false;
  // the box has lifted away but the app page is still being fetched: a full-screen "Laddar Maskinpark…" holds the place (never an empty screen). The page that
  // replaces #app takes it away with it; stop() removes it if the app never arrives.
  let splash = null;
  const showSplash = () => { const app = document.getElementById('app'); if (!app || splash) return; splash = document.createElement('div'); splash.innerHTML = '<div class="boot-splash" role="status" aria-live="polite"><div class="boot-mark"><img src="icons/icon-192.png" alt="" width="64" height="64"></div><div class="boot-title">Maskinpark</div><div class="boot-text">Laddar Maskinpark…</div><div class="lw-bar"><i></i></div></div>'; splash = splash.firstChild; app.appendChild(splash); if (window.__mpSplash) window.__mpSplash(splash); };
  const stop = () => { if (done) return; done = true; clearInterval(timer); el.remove(); if (splash) splash.remove(); box.classList.remove('is-waiting', 'leaving'); };
  return {
    stop,
    // approved: play the check, then lift the box away; resolves when the page may change
    success: (name = '') => new Promise((resolve) => {
      clearInterval(timer); el.classList.add('ok');
      text.textContent = name ? `Välkommen, ${name}!` : 'Välkommen!'; text.classList.remove('swap'); void text.offsetWidth; text.classList.add('swap');
      setTimeout(() => { box.classList.add('leaving'); showSplash(); setTimeout(resolve, calm() ? 0 : 340); }, calm() ? 250 : 1250);
    }),
  };
}

const firstName = (u) => String((u && (u.display_name || '')) || '').trim().split(/\s+/)[0].slice(0, 24);
