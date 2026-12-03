// Assistent: ask about the fleet and the manuals in plain Swedish, by typing or talking.
//
// How an answer is made (free to run - the only metered step is the optional language model):
//   1. SEARCH: the question is matched against the manuals' text (BM25 + a sv/en/de glossary, in this browser) and the product
//      catalogue; the best passages, labelled "[IC325 s.161]", are picked. No key, no server, no cost.
//   2. FLEET: a compact snapshot of machines, availability, what is due, bookings and open inspections (only what you may already see).
//   3. ANSWER: if a Groq key is available (the shared one on the server, or your own), the model writes the answer from 1 + 2 and
//      cites pages; the page links open the manual at that page. With no key - or when the free limit is hit - the best passages are
//      shown directly, so the assistant never goes silent.
// The assistant is read-only: it cannot change anything. It can draft a checklist (you decide to save it as a template) and write
// message drafts (you decide to send them from your own mail / SMS app).
import { html, raw, delegate, $, fitHeight, uid } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { createRagStore } from '../rag-store.js';
import { askDirect, getPersonalKey, setPersonalKey, clearPersonalKey, getModel, setModel, MODELS, looksLikeGroqKey } from '../assistant-client.js';
import { buildContext, mentionedMachines, mentionedModels, citationsIn, renderChat, listItems, wantsMessage, wantsChecklist, QUICK_PROMPTS } from '../../modules/assistant.js';
import { buildPassages, snippet } from '../../modules/rag.js';
import { dueTasks } from '../../modules/service-due.js';
import { todayStockholm } from '../../modules/calendar-range.js';
import { smsLink } from '../../modules/contact-links.js';
import * as logger from '../logger.js';

const STORE = 'mp_chat_v1';
const MODEL_LABEL = { 'llama-3.3-70b-versatile': 'Stor (bäst svar)', 'openai/gpt-oss-120b': 'Stor 2', 'llama-3.1-8b-instant': 'Snabb (sparar gratiskvot)' };
let rag = null;                                // survives re-renders: the manuals stay loaded while you move around
let snap = { at: 0, text: '', machines: [] };

const loadChat = () => { try { return JSON.parse(sessionStorage.getItem(STORE) || '[]').slice(-40); } catch { return []; } };
const saveChat = (m) => { try { sessionStorage.setItem(STORE, JSON.stringify(m.slice(-40))); } catch { /* not remembered */ } };

export async function render(ctx) {
  const { api } = ctx;
  if (!rag) rag = createRagStore(api);
  const [status, models] = await Promise.all([api.assistant.status(), api.models.list().catch(() => [])]);
  const manualCodes = models.filter((m) => m.manual_path).map((m) => m.code);
  const messages = loadChat();

  return {
    title: 'Assistent',
    html: html`<div class="chat-shell" id="shell">
      <div class="pdf-bar"><div class="grow"><h1 style="font-size:20px">Assistent</h1><div class="muted" id="mode"></div></div>
        <button class="icon-btn" data-act="clear" aria-label="Rensa samtalet" title="Rensa samtalet">${icon('close')}</button>
        <button class="icon-btn" data-act="settings" aria-label="Inställningar" title="Inställningar">${icon('machine')}</button></div>
      <div class="chat-scroll" id="chat" aria-live="polite"></div>
      <div class="chips" id="chips"></div>
      <form class="chat-input" id="f"><textarea name="q" id="q" rows="1" maxlength="1500" placeholder="Ställ en fråga…" aria-label="Din fråga"></textarea>
        <button type="button" class="icon-btn hidden" id="mic" data-act="mic" aria-label="Tala" title="Tala">${icon('mic')}</button>
        <button class="btn primary" type="submit" id="send" aria-label="Skicka">${icon('next', 20)}</button></form>
    </div>`,

    mount(root) {
      const stopFit = fitHeight($('#shell', root), { minHeight: 380 });
      const chat = $('#chat', root); const q = $('#q', root); const send = $('#send', root);
      let history = messages; let busy = false; let alive = true; let recog = null;
      const known = () => ({ machines: snap.machines, manuals: manualCodes });
      const modeText = () => (getPersonalKey() ? 'Egen Groq-nyckel' : status.shared ? 'Delad Groq-nyckel' : 'Endast sökning (ingen AI-nyckel)') + (manualCodes.length ? ` · ${manualCodes.length} manual${manualCodes.length === 1 ? '' : 'er'}` : ' · inga manualer inlagda');
      const setMode = () => { $('#mode', root).textContent = modeText(); };
      setMode();

      // ---- drawing --------------------------------------------------------------------------------------------------------------
      const bubble = (m, i) => {
        if (m.role === 'user') return `<div class="msg me"><div class="bub">${raw(renderChat(m.content, known())).__raw}</div></div>`;
        const cites = (m.cites || []).filter((c) => manualCodes.includes(c.model));
        const passages = (m.passages || []).map((p) => `<a class="pcard" href="#/manual/${encodeURIComponent(p.model)}?p=${Number(p.page)}"><b>${esc(p.model)} s.${Number(p.page)}</b><span>${esc(p.snippet)}</span></a>`).join('');
        const actions = [
          `<button class="btn text" data-act="copy" data-i="${i}">Kopiera</button>`,
          m.items && m.items.length >= 3 ? `<button class="btn text" data-act="tpl" data-i="${i}">Spara som besiktningsmall</button>` : '',
          m.draft ? `<a class="btn text" href="mailto:?subject=${encodeURIComponent('Maskinpark')}&body=${encodeURIComponent(m.content.slice(0, 1500))}">E-post</a><a class="btn text" href="sms:?&body=${encodeURIComponent(m.content.slice(0, 600))}">SMS</a>` : '',
        ].join('');
        return `<div class="msg"><div class="bub ai">${m.text ? raw(renderChat(m.content, known())).__raw : esc(m.content)}${m.note ? `<div class="muted" style="margin-top:6px">${esc(m.note)}</div>` : ''}
          ${passages ? `<div class="pcards">${passages}</div>` : ''}${cites.length ? `<div class="row wrap" style="margin-top:8px">${cites.map((c) => `<a class="chip on" href="#/manual/${encodeURIComponent(c.model)}?p=${c.page}">${esc(c.model)} s.${c.page}</a>`).join('')}</div>` : ''}
          <div class="row wrap" style="margin-top:4px">${actions}</div></div></div>`;
      };
      const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
      const draw = () => {
        chat.innerHTML = history.length ? history.map(bubble).join('') : `<div class="empty"><h2>Fråga om maskinerna och manualerna</h2><p>Jag kan svara på vad som är ledigt eller försenat, hitta rätt sida i manualen, föreslå checklistor och skriva utkast till meddelanden. Jag ändrar aldrig något själv.</p></div>`;
        $('#chips', root).innerHTML = history.length ? '' : QUICK_PROMPTS.map((p, i) => `<button class="chip" data-act="quick" data-i="${i}">${esc(p.label)}</button>`).join('');
        chat.scrollTop = chat.scrollHeight;
      };
      const typing = (t) => { let el = $('#typing', chat); if (!t) { if (el) el.remove(); return; } if (!el) { el = document.createElement('div'); el.id = 'typing'; el.className = 'msg'; chat.appendChild(el); } el.innerHTML = `<div class="bub ai muted">${esc(t)}</div>`; chat.scrollTop = chat.scrollHeight; };
      draw();

      // ---- the fleet snapshot (cached for a minute) ---------------------------------------------------------------------------------
      async function snapshot() {
        if (Date.now() - snap.at < 60000 && snap.text) return snap;
        const now = new Date(); const to = new Date(now.getTime() + 30 * 864e5).toISOString();
        const [machines, tasks, records, events, openInsp] = await Promise.all([api.machines.list(), api.service.tasksAll(), api.service.recordsAll(), api.events.list({ from: now.toISOString(), to }), api.inspections.openAll()]);
        const byModel = new Map(); tasks.forEach((t) => { if (!byModel.has(t.model_code)) byModel.set(t.model_code, []); byModel.get(t.model_code).push(t); });
        const byMachine = new Map(); records.forEach((r) => { if (!byMachine.has(r.machine_id)) byMachine.set(r.machine_id, []); byMachine.get(r.machine_id).push(r); });
        const due = {};
        for (const m of machines) {
          const d = dueTasks(byModel.get(m.model_code) || [], byMachine.get(m.id) || []);
          const bad = d.filter((x) => x.status === 'overdue' || x.status === 'soon');
          if (bad.length) due[m.number] = { overdue: d.filter((x) => x.status === 'overdue').length, soon: d.filter((x) => x.status === 'soon').length, tasks: bad.map((x) => x.task.task) };
        }
        const insp = [];
        for (const i of openInsp.slice(0, 8)) { try { const g = await api.inspections.get(i.id); const mm = machines.find((x) => x.id === i.machine_id); if (g && mm) insp.push({ machine_number: mm.number, name: g.name, done: g.items.filter((x) => x.done).length, total: g.items.length }); } catch { /* skip */ } }
        const evs = events.filter((e) => !e.cancelled_at).sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
        snap = { at: Date.now(), machines: machines.map((m) => m.number), text: buildContext({ today: todayStockholm(), machines, due, events: evs, inspections: insp }) };
        return snap;
      }

      // ---- one question -------------------------------------------------------------------------------------------------------------
      async function ask(text) {
        text = String(text || '').trim(); if (!text || busy) return;
        busy = true; send.disabled = true; q.value = ''; q.style.height = '';
        history.push({ role: 'user', content: text }); draw();
        try {
          typing('Läser maskindata…');
          const fleet = await snapshot();
          const asked = mentionedModels(text, manualCodes);
          const viaMachine = mentionedMachines(text, fleet.machines)[0];
          const machineModel = viaMachine ? manualCodes.find((c) => viaMachine.toUpperCase().startsWith(c.toUpperCase() + '-')) : null;
          const focus = asked[0] || machineModel || null;
          const toLoad = focus && manualCodes.includes(focus) ? [focus] : manualCodes;
          const need = toLoad.filter((c) => !rag.has(c));
          if (need.length) typing(`Läser in manualen ${need.join(', ')}…`);
          await rag.load(toLoad, (code, p) => typing(`Läser in manualen ${code}… ${Math.round(p * 100)} %`));
          typing('Söker i manualerna…');
          // machine numbers and model codes say WHICH manual (already chosen above) - left in the search text they would only add noise
          let sq = text;
          for (const code of [...mentionedMachines(text, fleet.machines), ...asked]) sq = sq.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
          sq = sq.replace(/\s+/g, ' ').trim() || text;
          const hits = rag.search(sq, { model: focus && rag.has(focus) ? focus : null, k: 10 });
          const passages = buildPassages(hits, { budget: 4800, perPage: 1 });
          let catalog = '';
          try { const r = await api.products.search(text); catalog = r.exact.slice(0, 4).map((p) => `${p.part_number} | ${p.name_sv || p.name_en} | ${p.manufacturer || ''}`).join('\n'); } catch { /* the catalogue is optional */ }
          const context = [
            passages.length ? 'MANUALUTDRAG (citera som [MODELL s.N]; finns svaret inte här, säg det):\n' + passages.map((p) => `${p.label} ${p.text}`).join('\n---\n') : 'MANUALUTDRAG: inga träffar i de inlästa manualerna.',
            catalog ? 'ARTIKELKATALOG (träffar):\n' + catalog : '',
            fleet.text,
          ].filter(Boolean).join('\n\n');
          const convo = history.slice(-8).map((m) => ({ role: m.role, content: m.content }));

          let out = null; let note = '';
          const personal = getPersonalKey();
          if (personal || status.shared) {
            typing('Skriver svar…');
            const call = (model) => (personal ? askDirect({ key: personal, messages: convo, context, model }) : api.assistant.chat({ messages: convo, context, model }));
            try { out = await call(getModel()); }
            catch (e) {
              if (e.code === 'ratelimit' && getModel() !== 'llama-3.1-8b-instant') { typing('Gratiskvoten är full - försöker med den snabba modellen…'); try { out = await call('llama-3.1-8b-instant'); note = 'Svarade med den snabba modellen eftersom gratiskvoten för den stora var full.'; } catch (e2) { note = e2.message; } }
              else note = e.message || 'Assistenten kunde inte nås.';
            }
          } else note = 'Ingen AI-nyckel är inställd - här är de bästa träffarna i manualerna.';
          typing(null);

          const used = passages.slice(0, 5).map((p) => ({ model: p.model, page: p.page, snippet: snippet(p.text, text, 220) }));
          if (out && out.reply) history.push({ role: 'assistant', content: out.reply, text: true, cites: citationsIn(out.reply), items: wantsChecklist(text) ? listItems(out.reply) : [], draft: wantsMessage(text), note });
          else history.push({ role: 'assistant', content: used.length ? 'Det här hittade jag i manualerna:' : 'Jag hittade inget om det i de inlästa manualerna.', passages: used, note });
        } catch (e) {
          typing(null); logger.error('Assistenten:', e);
          history.push({ role: 'assistant', content: 'Något gick fel när jag skulle svara.', note: e && e.message ? e.message : '' });
        } finally { busy = false; send.disabled = false; saveChat(history); draw(); }
      }

      // ---- controls -------------------------------------------------------------------------------------------------------------------
      $('#f', root).addEventListener('submit', (e) => { e.preventDefault(); ask(q.value); });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); ask(q.value); } });
      q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = Math.min(140, q.scrollHeight) + 'px'; });

      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SR) $('#mic', root).classList.remove('hidden');
      delegate(root, {
        quick: (el) => ask(QUICK_PROMPTS[Number(el.dataset.i)].text),
        clear: async () => { if (!history.length || await confirmDialog({ title: 'Rensa samtalet?', ok: 'Rensa' })) { history = []; saveChat(history); draw(); } },
        copy: async (el) => { const m = history[Number(el.dataset.i)]; try { await navigator.clipboard.writeText(m.content); toast('Kopierat'); } catch { toast('Kunde inte kopiera', { error: true }); } },
        tpl: async (el) => {
          const m = history[Number(el.dataset.i)];
          try { await api.inspections.saveTemplate({ name: ('AI-förslag ' + todayStockholm()).slice(0, 80), kind: 'other', items: m.items }); toast('Sparad som besiktningsmall - den kan ändras i 24 timmar'); }
          catch (e) { toast(e.message, { error: true }); }
        },
        mic: () => {
          if (recog) { recog.stop(); return; }
          recog = new SR(); recog.lang = 'sv-SE'; recog.interimResults = true; recog.continuous = false;
          const btn = $('#mic', root); btn.classList.add('on');
          recog.onresult = (ev) => { q.value = [...ev.results].map((r) => r[0].transcript).join(' '); q.dispatchEvent(new Event('input')); };
          recog.onerror = () => toast('Mikrofonen kunde inte användas.', { error: true });
          recog.onend = () => { btn.classList.remove('on'); recog = null; if (alive && q.value.trim().length > 2) q.focus(); };
          try { recog.start(); } catch { recog = null; btn.classList.remove('on'); }
        },
        settings: async () => {
          await openDialog({
            body: html`<div class="row"><h2 class="grow">Assistentens inställningar</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
              <p class="muted">Sökningen i manualerna fungerar alltid och kostar ingenting. För skrivna svar används Groqs gratisnivå.</p>
              <div class="card flat"><h3>Min egen Groq-nyckel</h3>
                <p class="muted" style="margin:4px 0 8px">Sparas bara i den här webbläsaren och skickas bara till Groq. Skaffa en gratis på console.groq.com. ${getPersonalKey() ? html`<b>En nyckel är sparad.</b>` : ''}</p>
                <form id="kf" class="row wrap"><label class="field grow" style="min-width:200px"><span class="sr">Groq-nyckel</span><input type="password" name="k" placeholder="gsk_…" autocomplete="off" maxlength="200"></label>
                  <button class="btn primary" type="submit">Spara</button>${getPersonalKey() ? html`<button type="button" class="btn danger" data-act="rmkey">Ta bort</button>` : ''}</form></div>
              <label class="field"><span>Modell</span><select id="mdl">${MODELS.map((m) => html`<option value="${m}" ${m === getModel() ? 'selected' : ''}>${MODEL_LABEL[m] || m}</option>`)}</select></label>
              <p class="muted">${status.shared ? 'En delad nyckel är inställd av en administratör - du behöver ingen egen.' : 'Ingen delad nyckel är inställd. En administratör kan lägga in en under Admin > AI.'}</p>
              <p class="muted">Integritet: din fråga, utdrag ur manualerna och maskindata (nummer, status, anteckningar) skickas till Groq för att skriva svaret. Skriv inga personuppgifter.</p>
              <div class="actions"><button class="btn primary" data-act="close">Klar</button></div>`,
            on: { rmkey: (el, e, c) => { clearPersonalKey(); toast('Nyckeln är borttagen'); c.close(); setMode(); } },
            onOpen: (dlg) => {
              dlg.querySelector('#mdl').addEventListener('change', (e) => setModel(e.target.value));
              dlg.querySelector('#kf').addEventListener('submit', (e) => {
                e.preventDefault(); const v = e.target.elements.k.value.trim();
                if (!looksLikeGroqKey(v)) return toast('Det där ser inte ut som en Groq-nyckel (börjar med gsk_).', { error: true });
                setPersonalKey(v); e.target.elements.k.value = ''; toast('Nyckeln är sparad i den här webbläsaren'); setMode();
              });
            },
          });
          setMode();
        },
      });
      return () => { alive = false; stopFit(); if (recog) { try { recog.abort(); } catch { /* done */ } } };
    },
  };
}
