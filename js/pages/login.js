// Login: e-post + lösenord, "kom ihåg mig", drag-to-verify after failed attempts, password reset.
import { html, raw, delegate, $, formField } from '../util.js';
import { armIdleLock } from '../idle-lock.js';
import { icon, openDialog, toast } from '../ui.js';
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
        <div style="text-align:center"><span class="logo lg" aria-hidden="true">M</span>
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
        <div style="text-align:center"><a href="#/">Tillbaka</a></div>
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
      const needSlider = (c) => { box.classList.remove('hidden'); challenge = c || challenge; slider.reset(); };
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
        try {
          const u = await api.auth.login({ email: f.email.trim(), password: f.password, remember: f.remember, challenge, trace: slider.trace() });
          form.elements.password.value = '';
          armIdleLock(!f.remember); sessionStorage.removeItem('mp_idled');
          const back = sessionStorage.getItem('mp_return'); sessionStorage.removeItem('mp_return');
          await wait.success();                                   // a short "welcome" while the first pages are fetched in the background
          ctx.go(u.role === 'pending' ? '#/login' : (back && back.startsWith('#/') ? back : '#/'));
        } catch (err) {
          wait.stop();
          form.elements.password.value = '';
          if (err.code === 'slider') { needSlider(err.challenge); show(err.message, 'warn'); }
          else if (err.code === 'invalid') { show(err.message); if (err.needsSlider) needSlider(err.challenge); }
          else if (err.code === 'locked') show(`${err.message}${err.retryAfterSec ? ` (${Math.ceil(err.retryAfterSec / 60)} min)` : ''}`);
          else show(err.message || 'Inloggningen misslyckades.');
        } finally { wait.stop(); btn.disabled = false; btn.textContent = 'Logga in'; }
      });
    },
  };
}

/**
 * The waiting animation after pressing "Logga in": a ring that draws itself while short status lines rotate (honest ones: what happens next),
 * and on success a check mark pops before the page changes. It also warms up the first pages so the app opens quickly.
 * Reduced-motion users get the same text without movement (see css).
 */
function loginWait(box) {
  const steps = ['Kontrollerar uppgifterna…', 'Skapar en säker anslutning…', 'Hämtar din maskinpark…'];
  const el = document.createElement('div');
  el.className = 'login-wait'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
  el.innerHTML = '<svg class="lw-ring" viewBox="0 0 60 60" width="64" height="64" aria-hidden="true"><circle class="lw-track" cx="30" cy="30" r="26"/><circle class="lw-arc" cx="30" cy="30" r="26"/><path class="lw-check" d="M18 31l8 8 16-17"/></svg><div class="lw-text"></div><div class="lw-bar"><i></i></div>';
  const text = el.querySelector('.lw-text'); text.textContent = steps[0];
  box.classList.add('is-waiting'); box.appendChild(el);
  let i = 0; const timer = setInterval(() => { i = Math.min(i + 1, steps.length - 1); text.textContent = steps[i]; }, 1100);
  import('../prefetch.js').then((m) => m.warmApp()).catch(() => {});
  let done = false;
  const stop = () => { if (done) return; done = true; clearInterval(timer); el.remove(); box.classList.remove('is-waiting'); };
  return {
    stop,
    success: () => new Promise((resolve) => { clearInterval(timer); el.classList.add('ok'); text.textContent = 'Välkommen!'; setTimeout(() => { resolve(); }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 150 : 700); }),
  };
}
