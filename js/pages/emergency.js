// Nödläge: when Supabase does not answer, staff can still LOOK at the data (machines, bookings, service history, parts, catalogue) from the newest
// backup file. The file is encrypted: the backup key (kept by the administrators) is what lets you in, so this is not a password-less back door.
// Read only: nothing can be saved; the decrypted copy is kept for this browser tab only (sessionStorage) and goes when the tab is closed.
import { html, $ } from '../util.js';
import { logoMark } from '../ui.js';
import { decryptBackup, rowCount } from '../../modules/backup-format.js';
import { backupToLocal, staffOf } from '../../modules/backup-to-local.js';
import { EMERGENCY_KEY } from '../api/index.js';

export async function render(ctx) {
  return {
    title: 'Nödläge',
    html: html`<div class="auth"><div class="box stack">
      <div style="text-align:center"><span class="logo-wrap">${logoMark(56)}</span>
        <h1 style="margin-top:14px;font-size:22px">Nödläge</h1><div class="muted">Använd en säkerhetskopia när Supabase inte svarar</div></div>
      <div class="banner">Du kan bara <b>läsa</b>: maskiner, bokningar, servicehistorik, delar och artiklar. Inget kan sparas, och inga nya inloggningar eller mejl fungerar. Kopian är högst ett dygn gammal.</div>
      <div id="msg" class="banner err hidden" role="alert"></div>
      <form id="f" class="stack" style="gap:14px" novalidate>
        <label class="field"><span>Säkerhetskopia (filen daily.bkp eller keep.bkp)</span><input type="file" name="file" accept=".bkp,application/octet-stream" required></label>
        <label class="field"><span>Säkerhetskopians nyckel (43 tecken, har administratörerna)</span><input type="password" name="key" autocomplete="off" spellcheck="false" required></label>
        <label class="field hidden" id="whoBox"><span>Öppna som</span><select name="who"></select></label>
        <div id="info" class="muted small"></div>
        <button class="btn primary big block" type="submit" id="go">Öppna kopian</button>
      </form>
      <div style="text-align:center"><a href="#/login">Tillbaka till inloggningen</a></div>
    </div></div>`,
    mount(root) {
      const form = $('#f', root); const msg = $('#msg', root); const btn = $('#go', root); const whoBox = $('#whoBox', root); const info = $('#info', root);
      let opened = null;
      const show = (t) => { msg.className = 'banner err'; msg.textContent = t; };
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault(); msg.className = 'banner err hidden';
        try {
          if (opened) {                                                  // second step: who is looking
            sessionStorage.setItem(EMERGENCY_KEY, JSON.stringify({ backup: opened, as: form.who.value }));
            location.hash = '#/'; location.reload(); return;
          }
          const f = form.file.files[0]; if (!f) return show('Välj filen med säkerhetskopian.');
          if (f.size > 64 * 1024 * 1024) return show('Filen är för stor för att vara en säkerhetskopia.');
          btn.disabled = true; btn.textContent = 'Öppnar…';
          const obj = await decryptBackup(new Uint8Array(await f.arrayBuffer()), form.key.value);
          const staff = staffOf(backupToLocal(obj));
          if (!staff.length) return show('Kopian innehåller ingen aktiv mekaniker eller administratör.');
          opened = obj; whoBox.classList.remove('hidden');
          form.who.replaceChildren(...staff.map((u) => { const o = document.createElement('option'); o.value = u.id; o.textContent = `${u.display_name || u.email} (${u.role === 'admin' ? 'administratör' : 'mekaniker'})`; return o; }));
          info.textContent = `Kopia från ${String(obj.created_at).slice(0, 16).replace('T', ' ')} med ${rowCount(obj)} rader. Välj vem du är och öppna.`;
          btn.textContent = 'Öppna i nödläge';
        } catch (e) { show(e && e.message ? e.message : 'Kopian gick inte att öppna.'); btn.textContent = 'Öppna kopian'; }
        finally { btn.disabled = false; }
      });
    },
  };
}
