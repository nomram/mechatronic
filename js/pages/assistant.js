// Assistent: ask about the fleet and the manuals in plain Swedish, by typing or talking.
//
// How an answer is made (free to run - the only metered step is the optional language model):
//   1. SEARCH: the question is matched against the manuals' text (BM25 + a sv/en/de glossary, in this browser) and the product
//      catalogue; the best passages, labelled "[IC325 s.161]", are picked. No key, no server, no cost.
//   2. FLEET: a compact snapshot of machines, availability, what is due, bookings and open inspections (only what you may already see).
//   3. ANSWER: if a Groq key is available (the shared one on the server, or your own), the model answers from 1 + 2 and cites pages. When
//      that is not enough it first writes a PLAN of lookups (manual pages, parts and shelves, free machines, sums ...), which this page
//      does with your own rights and shows as it goes; then it answers, or plans again, at most three times (assistant-agent.js).
//      With no key - or when the free limit is hit - the best passages are shown directly, so the assistant never goes silent.
//   CHECK: page references, article numbers and figures in the answer are compared with what the model was given; the rest is marked.
//   A FAULT is worked through one question at a time (modules/assistant-guide.js), and what solved it is saved in the machine's service log.
//   A PHOTO is described in words once, by the one free model that can see; the question is then answered from the words.
// The assistant never changes anything by itself. It can PROPOSE what a person can do by hand - book a machine, record a service, set where
// a machine stands, start an inspection, message a colleague, put parts on the order list, open a page or call - as cards that do nothing
// until "Bekräfta" is pressed (modules/assistant-actions.js validates each one, js/assistant-run.js runs it with the person's own rights and
// the database audit-logs it). It can also draft a checklist (you decide to save it) and message drafts (you send them from your own app).
import { html, raw, asHtml, delegate, $, fitHeight, formField } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { sharedRagStore } from '../rag-store.js';
import { itemsIn, itemsOfConversation, family, manualsOf } from '../../modules/manual-relations.js';
import { askDirect, getPersonalKey, setPersonalKey, clearPersonalKey, getModel, setModel, getEffort, setEffort, personalQuota, getBackendPref, setBackendPref, MODEL_CATALOG, EFFORTS, AUTO, modelInfo, looksLikeGroqKey } from '../assistant-client.js';
import { quotaSummary } from '../../supabase/functions/_shared/assistant-core.js';
import { extractActions, describeAction } from '../../modules/assistant-actions.js';
import { runAction } from '../assistant-run.js';
import { createLookups } from '../assistant-lookups.js';
import { prepareImage } from '../image-tools.js';
import { stepLabel, partLine, joinResults, splitNext, readInPicture } from '../../modules/assistant-tools.js';
import { checkAnswer, checkLine, recheckQuestion } from '../../modules/assistant-check.js';
import { splitChoices, faultCase, caseText } from '../../modules/assistant-guide.js';
import { readDictation, acceptWord } from '../../modules/dictation.js';
import { MAX_ROUNDS, MAX_IMAGES } from '../../supabase/functions/_shared/assistant-agent.js';
import * as LLM from '../local-llm.js';
import { LOCAL_LIMITS } from '../../modules/llm-tools.js';
import { buildContext, mentionedMachines, mentionedModels, citationsIn, renderChat, listItems, wantsMessage, wantsChecklist, QUICK_PROMPTS } from '../../modules/assistant.js';
import { buildPassages, snippet } from '../../modules/rag.js';
import { classify, makePlan, runPlan, factLines, matchTasks, SOURCES } from '../../modules/assistant-plan.js';
import { describeInterval } from '../../modules/seed-service.js';
import { planConversation, nowHint, followUpQuery, searchRequest, wantsActions, dayLabel, SESSION_GAP_MS } from '../../modules/assistant-memory.js';
import { dueTasks } from '../../modules/service-due.js';
import { todayStockholm } from '../../modules/calendar-range.js';
import { smsLink } from '../../modules/contact-links.js';
import * as logger from '../logger.js';

const STORE = 'mp_chat_v2';                    // kept on this device, per person: the conversation is still there days later (the assistant gets the latest part whole and the rest as a short digest)
let chatUser = null;
const chatKey = () => `${STORE}_${(chatUser && chatUser.id) || 'x'}`;
let rag = null;                                // survives re-renders: the manuals stay loaded while you move around
let snap = { at: 0, text: '', short: '', machines: [], lines: new Map() };

const loadChat = () => { try { return JSON.parse(localStorage.getItem(chatKey()) || '[]').slice(-200); } catch { return []; } };
const KEEP_PICS = 12;                          // small copies of the latest photos stay in the talk on this device; older ones keep only their description
const saveChat = (m) => {
  let left = KEEP_PICS; const list = m.slice(-200).reverse().map((x) => (x.pics && (left -= x.pics.length) < 0 ? { ...x, pics: undefined } : x)).reverse();
  for (const l of [list, list.map((x) => (x.pics ? { ...x, pics: undefined } : x))]) try { localStorage.setItem(chatKey(), JSON.stringify(l)); return; } catch { /* full: once more without pictures, or not remembered */ }
};
class Stopped extends Error {}

export async function render(ctx) {
  const { api } = ctx;
  chatUser = ctx.user;
  if (!rag) rag = sharedRagStore(api);
  const [status, models, localStatus] = await Promise.all([api.assistant.status(), api.models.list().catch(() => []), LLM.status().catch(() => ({ configured: false, webgpu: false, downloaded: false, ready: false }))]);
  // spare parts lists, circuits ... are searchable too; a file shared by several models is indexed once
  const docRows = (await Promise.all(models.map((m) => api.documents.list(m.code).catch(() => [])))).flat();
  const docCodes = docRows.filter((d, i) => docRows.findIndex((x) => x.path === d.path) === i).map((d) => d.code);
  const manualCodes = [...models.filter((m) => m.manual_path).map((m) => m.code), ...docCodes];
  const messages = loadChat();
  // "Fråga om den här" on a machine, an article or a manual page: #/assistent?maskin=IC325-1 | ?del=714.842 | ?manual=IC325&s=12
  const word = (v, n) => String(v || '').replace(/[^\p{L}\p{N} ._/+-]/gu, '').trim().slice(0, n);
  const topic = () => {
    const { maskin, del, manual, s } = ctx.query || {};
    if (word(maskin, 40)) { const n = word(maskin, 40).toUpperCase(); return { label: n, step: { verktyg: 'maskin', maskin: n }, ask: ['Vad behöver göras på den?', 'När är den ledig?', 'Den har ett fel, hjälp mig att felsöka'] }; }
    if (word(del, 60)) { const n = word(del, 60); return { label: `del ${n}`, step: { verktyg: 'delar', fraga: n }, ask: ['Var ligger den och hur många finns?', 'Var sitter den och hur byter jag den?', 'Är den redan beställd?'] }; }
    const c = manualCodes.find((x) => x.toUpperCase() === word(manual, 40).toUpperCase());
    if (c) { const n = Math.floor(Number(s)); const page = n >= 1 && n <= 9999; return { label: page ? `${c} sidan ${n}` : `manualen ${c}`, model: c, step: page ? { verktyg: 'sida', modell: c, sida: n } : null, ask: page ? ['Förklara sidan enkelt', 'Vilka delar och värden nämns här?', 'Gör en checklista av sidan'] : ['Vilken service ska göras och hur ofta?', 'Vilka är de vanligaste felen?'] }; }
    return null;
  };

  return {
    title: 'Assistent',
    html: html`<div class="chat-shell" id="shell">
      <div class="pdf-bar"><div class="grow"><h1 style="font-size:20px">Assistent</h1><div class="muted" id="mode"></div><div class="quota" id="quota" aria-live="polite"></div><button class="btn text hidden" id="dl" data-act="dl" style="padding:0;height:auto;min-height:0">Ladda ner offline-assistenten</button></div>
        <button class="icon-btn" data-act="clear" aria-label="Rensa samtalet" title="Rensa samtalet">${icon('close')}</button>
        <button class="icon-btn" data-act="settings" aria-label="Inställningar" title="Inställningar">${icon('settings')}</button></div>
      <div class="chat-scroll" id="chat" aria-live="polite"></div>
      <div class="topic hidden" id="topic"></div>
      <div class="chips" id="chips"></div>
      <div class="ai-bar" id="aibar"></div>
      <div class="heard hidden" id="heard" aria-live="polite"></div>
      <div class="chat-pics hidden" id="pics"></div>
      <form class="chat-input" id="f"><button type="button" class="icon-btn" data-act="pic" aria-label="Lägg till bild" title="Lägg till bild">${icon('camera')}</button><input type="file" id="picfile" accept="image/*" multiple hidden><textarea name="q" id="q" rows="1" maxlength="1500" placeholder="Ställ en fråga…" aria-label="Din fråga"></textarea>
        <button type="button" class="icon-btn hidden" id="mic" data-act="mic" aria-label="Tala" title="Tala">${icon('mic')}</button>
        <button class="btn primary" type="submit" id="send" aria-label="Skicka">${icon('next', 20)}</button></form>
    </div>`,

    mount(root) {
      const stopFit = fitHeight($('#shell', root), { minHeight: 380 });
      const chat = $('#chat', root); const q = $('#q', root); const send = $('#send', root);
      let history = messages; let busy = false; let stopNow = null; let pics = []; let about = topic(); let heard = []; let alive = true; let recog = null;
      const known = (m) => ({ machines: snap.machines, manuals: manualCodes, unsure: m && m.check ? m.check.bad.map((b) => b.text) : [] });
      const local = { ...localStatus };                            // { configured, webgpu, downloaded, ready, sizeGB, device, reason }
      const groqOk = () => !!(getPersonalKey() || status.shared);
      const localOk = () => local.configured && local.webgpu && local.downloaded;
      // the order of preference: the on-device model (when set up AND downloaded), then Groq, then plain manual search
      const pickBackend = () => {
        const pref = getBackendPref();
        if (pref === 'groq') return groqOk() ? 'groq' : localOk() ? 'local' : 'search';
        if (pref === 'local') return localOk() ? 'local' : groqOk() ? 'groq' : 'search';
        return localOk() ? 'local' : groqOk() ? 'groq' : 'search';
      };
      const modeText = () => ({ local: 'Offline-modell på din enhet', groq: getPersonalKey() ? 'Groq (egen nyckel)' : 'Groq (delad nyckel)', search: 'Endast sökning (ingen AI)' }[pickBackend()])
        + (manualCodes.length ? ` · ${manualCodes.length} manual${manualCodes.length === 1 ? '' : 'er'}` : ' · inga manualer inlagda');
      const setMode = () => { $('#mode', root).textContent = modeText(); $('#dl', root).classList.toggle('hidden', !(local.configured && local.webgpu && !local.downloaded)); };
      setMode();

      // ---- the free quota (like Claude's "how much is left today") and the model / thinking pickers ------------------------------------
      let quota = null;
      const usingShared = () => !getPersonalKey() && status.shared;
      async function loadQuota() {
        try {
          if (getPersonalKey()) quota = personalQuota();
          else if (status.shared) { const r = await api.assistant.quota(); quota = r ? quotaSummary(r.usage, r.keys || 1) : null; }
          else quota = null;
        } catch { quota = null; }
        drawQuota();
      }
      function drawQuota() {
        const el = $('#quota', root); if (!el) return;
        if (!quota || !groqOk() || pickBackend() === 'local') { el.innerHTML = ''; return; }
        const pct = Math.round(Math.max(0, Math.min(1, quota.fraction)) * 100);
        const tone = quota.questionsLeft === 0 ? 'out' : pct < 20 ? 'low' : '';
        const rows = [`Alla modeller och alla som frågar: ${quota.requestsToday} av ${quota.requestLimit} frågor idag (högst ${quota.perMinute} i minuten)`, ...quota.models.map((m) => `${m.label}: ${m.questions} frågor kvar (${m.requests}/${m.requestLimit} använda, ${Math.round(m.tokens / 1000)}k av ${Math.round(m.tokenLimit / 1000)}k tokens)`)].join('\n');
        el.innerHTML = `<div class="qbar ${tone}" role="img" aria-label="Kvar idag: ${pct} procent" title="${esc(rows)}"><i style="width:${pct}%"></i></div><span>Kvar idag: ca <b>${quota.questionsLeft}</b> av ${quota.questionsTotal} frågor</span>`;
      }
      function drawBar() {
        const bar = $('#aibar', root); if (!bar) return;
        const ms = [{ id: AUTO, label: 'Auto (bäst först, reserv vid fel)' }, ...MODEL_CATALOG.map((m) => ({ id: m.id, label: `${m.label} - ${m.hint}` }))];
        bar.innerHTML = `<label><span>Modell</span><select id="aimodel" aria-label="Modell">${ms.map((m) => `<option value="${esc(m.id)}" ${m.id === getModel() ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>`
          + `<label><span>Tänk</span><select id="aieffort" aria-label="Tänkenivå (mer tankearbete kostar mer av kvoten)">${EFFORTS.map((e) => `<option value="${e.key}" ${e.key === getEffort() ? 'selected' : ''}>${e.label}</option>`).join('')}</select></label>`;
      }

      // ---- drawing --------------------------------------------------------------------------------------------------------------
      // one line per step: what was looked up, why, and what came of it
      const stepList = (steps) => `<ol>${steps.map((s) => `<li class="${s.skipped ? 'skip' : s.busy ? 'busy' : s.answers ? 'yes' : 'no'}"><b>${esc(s.label)}</b>${s.why ? ` <i>${esc(s.why)}</i>` : ''}${s.detail ? `<span>${raw(renderChat(String(s.detail).slice(0, 220), known())).__raw.replace(/<\/?p>/g, '')}</span>` : ''}</li>`).join('')}</ol>`;
      const bubble = (m, i) => {
        if (m.role === 'user') return `<div class="msg me"><div class="bub">${(m.pics || []).filter((x) => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x)).map((x) => `<img class="bub-pic" src="${x}" alt="Din bild">`).join('')}${m.om ? `<span class="om">Om ${esc(m.om)}</span>` : ''}${raw(renderChat(m.content, known())).__raw}</div></div>`;
        const cites = (m.cites || []).filter((c) => manualCodes.includes(c.model));
        const passages = (m.passages || []).map((p) => `<a class="pcard" href="#/manual/${encodeURIComponent(p.model)}?p=${Number(p.page)}"><b>${esc(p.model)} s.${Number(p.page)}</b><span>${esc(p.snippet)}</span></a>`).join('');
        // what the assistant proposes to DO: each is a card, and nothing happens until "Bekräfta" is pressed
        const cards = (m.acts || []).map((x, j) => {
          const d = describeAction(x.a);
          const foot = x.state === 'open' ? `<div class="row wrap" style="margin-top:8px"><button class="btn primary" data-act="act-ok" data-i="${i}" data-j="${j}">${esc(d.button)}</button><button class="btn" data-act="act-no" data-i="${i}" data-j="${j}">Avvisa</button></div>`
            : x.state === 'running' ? '<div class="muted" style="margin-top:6px">Arbetar…</div>'
            : x.state === 'done' ? `<div style="margin-top:6px"><b>Klart.</b> ${esc(x.msg)}</div>`
            : x.state === 'no' ? '<div class="muted" style="margin-top:6px">Avvisad.</div>'
            : `<div class="muted" style="margin-top:6px"><b>Det gick inte:</b> ${esc(x.msg)}</div><div class="row wrap" style="margin-top:6px"><button class="btn" data-act="act-ok" data-i="${i}" data-j="${j}">Försök igen</button></div>`;
          return `<div class="card flat actcard" style="margin-top:8px"><div class="row"><b class="grow">${esc(d.title)}</b>${d.writes ? '<span class="chip">ändrar data</span>' : ''}</div>${d.lines.map((l) => `<div class="muted">${esc(l)}</div>`).join('')}${foot}</div>`;
        }).join('');
        const done = m.think && m.think.steps ? m.think.steps.filter((s) => !s.skipped).length : 0;
        const thinking = m.think && m.think.steps ? `<details class="think"><summary>Så tänkte jag · ${done} steg</summary><div class="think-sum">${esc(m.think.summary)}</div>${stepList(m.think.steps)}</details>` : '';
        const nexts = i === history.length - 1 && !busy && m.next && m.next.length ? `<div class="chips nexts">${m.next.map((t, j) => `<button class="chip" data-act="next" data-i="${i}" data-j="${j}">${esc(t)}</button>`).join('')}</div>` : '';
        const last = i === history.length - 1 && !busy;
        // troubleshooting: the answers to choose from, and the way out when it is solved
        const choices = last && m.choices && m.choices.length ? `<div class="choices" role="group" aria-label="Svara">${m.choices.map((t, j) => `<button class="btn" data-act="choice" data-i="${i}" data-j="${j}">${esc(t)}</button>`).join('')}</div>` : '';
        const solved = last && m.fault && !m.solved ? `<button class="btn text" data-act="solved" data-i="${i}">${asHtml(icon('check', 18))} Det löste felet</button>` : '';
        const line = checkLine(m.check); const doubts = m.check && m.check.bad.length;
        const checked = line ? `<div class="checked${doubts ? ' doubt' : ''}">${asHtml(icon(doubts ? 'warn' : 'check', 16))}<span>${esc(line)}${doubts && last ? ` <button class="btn text sm" data-act="recheck" data-i="${i}">Kolla igen</button>` : ''}</span></div>` : '';
        const actions = [
          solved,
          `<button class="btn text" data-act="copy" data-i="${i}">Kopiera</button>`,
          m.items && m.items.length >= 3 ? `<button class="btn text" data-act="tpl" data-i="${i}">Spara som besiktningsmall</button>` : '',
          m.draft ? `<a class="btn text" href="mailto:?subject=${encodeURIComponent('Maskinpark')}&body=${encodeURIComponent(m.content.slice(0, 1500))}">E-post</a><a class="btn text" href="sms:?&body=${encodeURIComponent(m.content.slice(0, 600))}">SMS</a>` : '',
        ].join('');
        return `<div class="msg${nexts ? ' has-next' : ''}"><div class="bub ai">${m.step ? `<div class="muted small">Felsökning · steg ${Number(m.step)}</div>` : ''}${m.text ? raw(renderChat(m.content, known(m))).__raw : esc(m.content)}${choices}${checked}${m.note || m.via ? `<div class="muted" style="margin-top:6px">${esc([m.via === 'local' ? 'Offline-modell' : m.via === 'groq' ? 'Groq' : '', m.note].filter(Boolean).join(' · '))}</div>` : ''}
          ${thinking}${passages ? `<div class="pcards">${passages}</div>` : ''}${cites.length ? `<div class="row wrap" style="margin-top:8px">${cites.map((c) => `<a class="chip on" href="#/manual/${encodeURIComponent(c.model)}?p=${c.page}">${esc(c.model)} s.${c.page}</a>`).join('')}</div>` : ''}
          ${cards}
          <div class="row wrap" style="margin-top:4px">${actions}</div></div>${nexts}</div>`;
      };
      const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
      const draw = () => {
        const withDays = (m, i) => ((i === 0 || (m.t && history[i - 1].t && m.t - history[i - 1].t > SESSION_GAP_MS) || (i === 0 && m.t)) && m.t ? `<div class="day-sep" title="Äldre samtal minns assistenten i sammanfattad form"><span>${esc(dayLabel(m.t))}</span></div>` : '') + bubble(m, i);
        chat.innerHTML = history.length ? history.map(withDays).join('') : `<div class="empty"><h2>Fråga om maskinerna och manualerna</h2><p>Jag hittar rätt sida i manualen, ser vad som är ledigt eller försenat, säger på vilken hylla en del ligger och räknar åt dig. Skicka gärna en bild på en skylt, en del eller ett fel. Jag ändrar aldrig något utan att du trycker på knappen.</p></div>`;
        const used = about && history.some((m) => m.om === about.label && m.t > opened);
        $('#chips', root).innerHTML = about && !used ? about.ask.map((t, i) => `<button class="chip" data-act="topicask" data-i="${i}">${esc(t)}</button>`).join('') : history.length ? '' : QUICK_PROMPTS.map((p, i) => `<button class="chip" data-act="quick" data-i="${i}">${esc(p.label)}</button>`).join('');
        const box = $('#topic', root); box.classList.toggle('hidden', !about);
        box.innerHTML = about ? `<span>Vi pratar om <b>${esc(about.label)}</b></span><button type="button" class="icon-btn" data-act="notopic" aria-label="Sluta prata om ${esc(about.label)}" title="Prata om något annat">${asHtml(icon('close', 16))}</button>` : '';
        chat.scrollTop = chat.scrollHeight;
      };
      const opened = Date.now();
      // while it works: how it read the question, the steps so far, and what it is doing right now
      let live = null;
      const typing = (t) => {
        let el = $('#typing', chat); if (!t) { if (el) el.remove(); live = null; return; }
        if (!el) { el = document.createElement('div'); el.id = 'typing'; el.className = 'msg'; chat.appendChild(el); }
        const low = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120;
        el.innerHTML = `<div class="bub ai muted">${live ? `<div class="think live"><div class="think-sum">${esc(live.summary)}</div>${live.steps.length ? stepList(live.steps) : ''}</div>` : ''}<div class="now"><i class="dot-spin" aria-hidden="true"></i>${esc(t)}</div></div>`;
        if (live) { [...el.querySelectorAll('.think li')].slice(live.shown || 0).forEach((li) => li.classList.add('new')); live.shown = live.steps.length; }      // only what is new slides in
        if (low) chat.scrollTop = chat.scrollHeight;
      };
      draw();
      drawBar(); loadQuota();
      $('#aibar', root).addEventListener('change', (e) => { if (e.target.id === 'aimodel') setModel(e.target.value); if (e.target.id === 'aieffort') setEffort(e.target.value); });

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
        const data = { today: todayStockholm(), machines, due, events: evs, inspections: insp };
        // one short line per machine for the on-device model's lookup tool
        const lines = new Map(machines.map((m) => [m.number, buildContext({ today: data.today, machines: [m], due, events: evs.filter((e) => e.machine_number === m.number), inspections: insp.filter((i) => i.machine_number === m.number) }, { maxChars: 700 })]));
        snap = { at: Date.now(), machines: machines.map((m) => m.number), text: buildContext(data), short: buildContext(data, { maxChars: LOCAL_LIMITS.fleetChars }), lines };
        return snap;
      }

      // ---- one question -------------------------------------------------------------------------------------------------------------
      const setBusy = (on) => { busy = on; send.innerHTML = asHtml(icon(on ? 'close' : 'next', 20)); send.setAttribute('aria-label', on ? 'Stoppa' : 'Skicka'); send.title = on ? 'Stoppa' : ''; };
      async function ask(text) {
        text = String(text || '').trim(); if (busy || (!text && !pics.length)) return;
        const images = pics; pics = []; drawPics();
        if (!text) text = images.length > 1 ? 'Vad visar bilderna, och vad behöver jag veta?' : 'Vad visar bilden, och vad behöver jag veta?';
        setBusy(true); q.value = ''; q.style.height = '';
        const mine = { role: 'user', content: text, t: Date.now(), ...(images.length ? { pics: images.map((x) => x.thumb) } : {}), ...(about ? { om: about.label } : {}) };
        heard = []; drawHeard();
        history.push(mine); draw();
        const abort = new AbortController(); const stop = new Promise((_, no) => { stopNow = () => { abort.abort(); no(new Stopped()); }; }); stop.catch(() => {});
        const run = { stopped: false };
        try { await Promise.race([answer(text, images, mine, run, abort.signal), stop]); }
        catch (e) {
          run.stopped = true;
          if (e instanceof Stopped) history.push({ role: 'assistant', content: 'Stoppad. Ställ frågan igen när du vill.' });
          else { logger.error('Assistenten:', e); history.push({ role: 'assistant', content: 'Något gick fel när jag skulle svara.', note: e && e.message ? e.message : '' }); }
        } finally { stopNow = null; typing(null); setBusy(false); saveChat(history); draw(); }
      }

      async function answer(text, images, mine, state, signal) {
          const say = (t) => { if (!state.stopped && alive) typing(t); };
          // the picture first: one model looks at it once and says in words what it shows
          let seen = '';
          const looked0 = [];
          if (images.length) {
            if (!groqOk()) throw new Error('Bilder kan bara läsas när en Groq-nyckel är inställd.');
            live = { summary: images.length > 1 ? 'Jag börjar med att titta på bilderna.' : 'Jag börjar med att titta på bilden.', steps: [] }; say('Tittar på bilden…');
            const look = { images: images.map((x) => x.photo), question: text, hint: models.map((m) => m.code).join(', ') };
            const own = getPersonalKey(); const r = own ? await askDirect({ key: own, look, signal }) : await api.assistant.chat({ look });
            if (state.stopped) return;
            seen = String(r.reply || '').slice(0, 1800); mine.see = seen;
            if (r.quota) { quota = r.quota; drawQuota(); }
            looked0.push({ label: images.length > 1 ? 'Tittade på bilderna' : 'Tittade på bilden', detail: seen.replace(/\s+/g, ' ').replace(/\*\*/g, ''), answers: true });
          }
          const read = seen ? readInPicture(seen) : '';               // numbers and names on a plate: they say which model it is and what to look for
          say('Läser maskindata…');
          const fleet = await snapshot();
          // PLAN FIRST: what kind of answer is wanted, and where is it found? Only then look - and stop at the first source that answers.
          const going = faultCase(history, Date.now(), (t) => classify(t).intent === 'fault' && itemsIn(t, models).length > 0);                            // a fault being worked through: this is the answer to its last question
          const subject = about;                                       // what the person pressed "Fråga om den här" on
          const readManuals = (codes) => rag.load(codes, (code, p) => say(`Läser in manualen ${code}… ${Math.round(p * 100)} %`));
          const lookup = createLookups({ api, rag, manualCodes, readManuals, nearManuals: () => (items.items.length ? near() : []) });
          const topicData = subject && subject.step ? await lookup(subject.step) : null;
          const topicModel = subject ? subject.model || (await api.machines.list().catch(() => [])).filter((m) => m.number === subject.label).map((m) => m.model_code)[0] || '' : '';
          const thought = makePlan(text, models, `${read} ${seen} ${topicModel} ${going ? going.problem : ''}`);
          if (going && thought.intent !== 'status' && thought.intent !== 'action') { Object.assign(thought, { intent: 'fault', steps: ['manual'], summary: `Vi felsöker vidare${thought.models.length ? ' på ' + thought.models.join(', ') : ''}.` }); }
          const fault = thought.intent === 'fault'; const step = going && fault ? going.steps.length + 1 : 1;
          live = { summary: thought.summary, steps: [...looked0] }; say('Funderar…');
          // the catalogue is optional: an error just means no matches
          const catalogOf = async (words) => { try { return (await api.products.search(words)).exact.slice(0, 4).map(partLine).join('\n'); } catch { return ''; } };
          const partWords = read && !thought.models.length ? read.slice(0, 60) : text;
          const looked = {};                                           // the catalogue lines, found when the plan reaches that step
          const run = await runPlan(thought, {
            fakta: async () => { const f = factLines(models, thought.models, thought.aspects); return { found: f.length > 0, answers: thought.aspects.length > 0 && f.length > 0, lines: f.map((x) => `${x.model}: ${x.text}`), detail: f.length ? f.map((x) => `${x.model}: "${x.text}"`).join(' ') : 'Inget om det i modellens fakta.' }; },
            service: async () => {
              const lines = [];
              for (const code of thought.models.slice(0, 2)) { const tasks = await api.service.tasks(code).catch(() => []); for (const h of matchTasks(tasks, text, (t) => t.kind === 'first' ? '' : describeInterval({ kind: t.kind, days: t.every_days, months: t.every_months, hours: t.every_hours }))) lines.push(`${code}: ${h.task}${h.interval ? ' (' + h.interval + ')' : ''}`); }
              return { found: lines.length > 0, answers: thought.intent === 'service' && lines.length > 0, lines, detail: lines.length ? lines.slice(0, 4).join(' · ') : 'Ingen servicepunkt som passar.' };
            },
            manual: async () => ({ found: true, detail: 'Söker i manualerna.' }),                                   // done below, when the manuals are read
            katalog: async () => { looked.catalog = await catalogOf(partWords); return { found: !!looked.catalog, detail: looked.catalog ? 'Hittade artiklar.' : 'Inga artiklar.' }; },
            maskindata: async () => ({ found: true, answers: thought.intent === 'status', detail: 'Läser maskinläget.' }),
          }, (s, st) => { if (st === 'start') say(`${SOURCES[s].label}…`); });
          let skipManuals = !!run.answeredBy && run.answeredBy !== 'manual';        // an earlier step had the answer: no manual is read or searched
          const factText = [...((run.results.fakta && run.results.fakta.lines) || []), ...((run.results.service && run.results.service.lines) || [])];
          const factAnswer = run.answeredBy === 'fakta' || run.answeredBy === 'service' ? factText : [];        // what can be shown as THE answer when no AI answers
          const asked = mentionedModels(text, manualCodes);
          // which manuals: those of the item asked about, and its relatives (modules/manual-relations.js). Only a question naming nothing reads all.
          let items = itemsOfConversation([text, read, topicModel].filter(Boolean).join(' '), history.slice(0, -1).filter((m) => m.role === 'user').map((m) => m.content), models);
          const own = () => manualsOf(items.items, models, docRows);
          const near = () => manualsOf(family(items.items), models, docRows);
          const toLoad = items.items.length ? near() : manualCodes;
          const need = toLoad.filter((c) => !rag.has(c));
          if (!skipManuals) {
            if (need.length) say(`Läser in manualen ${need.join(', ')}…`);
            await readManuals(toLoad);
            say('Söker i manualerna…');
          }
          // the item's own manuals first, its relatives' when that was not enough, never the others'
          const find = (words) => {
            if (!items.items.length) return rag.search(words, { k: 10 });
            const mine = own().filter((c) => rag.has(c)); const group = near().filter((c) => rag.has(c));
            const hit = rag.search(words, { model: mine.length ? mine : group, k: 10 });
            return mine.length && hit.length < 3 ? [...hit, ...rag.search(words, { model: group, k: 10 }).filter((h) => !hit.some((x) => x.doc === h.doc))].slice(0, 10) : hit;
          };
          // machine numbers and model codes say WHICH manual (already chosen above) - left in the search text they would only add noise
          let sq = text;
          for (const code of [...mentionedMachines(text, fleet.machines), ...asked]) sq = sq.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
          sq = sq.replace(/\s+/g, ' ').trim() || text;
          // a short follow-up ("och den andra?") is searched together with the question before it; a weak result in one manual widens to all of them
          const sqf = seen ? `${sq} ${read}`.trim() : going && fault ? `${going.problem} ${going.steps[going.steps.length - 1].q} ${sq}`.slice(0, 400) : followUpQuery(sq, history.slice(0, -1));
          let hits = skipManuals ? [] : find(sqf);
          // the item was only carried over from an earlier question and its manuals have nothing: the talk has moved on, so look everywhere
          if (!skipManuals && !hits.length && items.items.length && items.inherited) { items = { items: [], inherited: false }; await readManuals(manualCodes); hits = find(sqf); }
          let hitsUsed = hits;
          const mt = run.trace.find((x) => x.source === 'manual' && !x.skipped);
          if (mt) { mt.found = hits.length > 0; mt.answers = hits.length > 0; mt.detail = hits.length ? `${hits.length} träffar${items.items.length ? ' för ' + items.items.join(', ') : ''}.` : items.items.length ? `Inget om det i manualerna för ${items.items.join(', ')}.` : 'Inga träffar i de inlästa manualerna.'; }
          const think = { summary: thought.summary, steps: [...looked0, ...run.trace.filter((x) => !x.skipped).map((x) => ({ label: x.label, detail: x.detail, answers: x.answers || x.found }))] };
          // a fault: has something like it been solved here before?
          let solvedBefore = null;
          if (fault) {
            const named = mentionedMachines([text, going ? going.problem : '', subject ? subject.label : ''].join(' '), fleet.machines)[0];
            solvedBefore = await lookup({ verktyg: 'losningar', fraga: going ? `${going.problem} ${text}` : `${text} ${read}`, maskin: named, modell: items.items[0] });
            think.steps.push({ label: 'Tidigare lösningar', detail: solvedBefore.detail, answers: solvedBefore.ok });
          }
          if (topicData) think.steps.unshift({ label: stepLabel(subject.step), detail: topicData.detail, answers: topicData.ok });
          live = think;
          // what goes to the model: the latest part of THIS session word for word, everything older as a short digest, and a hint about now
          const plan = planConversation(history, { now: Date.now() });
          const convo = plan.messages;
          const sessionHint = () => { let page = '', machine = ''; try { page = sessionStorage.getItem('mp_prev_page') || ''; machine = sessionStorage.getItem('mp_last_machine') || ''; } catch { /* none */ } return nowHint({ today: todayStockholm(), time: new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm' }), name: ctx.user && ctx.user.display_name, role: ctx.user && ctx.user.role, page, machine }); };
          const fitLines = (t, max) => (t.length <= max ? t : t.slice(0, Math.max(0, max - 20)).replace(/\n[^\n]*$/, '') + '\n(utdraget kortat)');
          const catalog = looked.catalog !== undefined ? looked.catalog : (run.answeredBy ? '' : await catalogOf(partWords));          // the catalogue is optional: an error just means no matches

          // Groq: a first look goes with the question. When that is not enough the model plans lookups; we do them and it goes on from there.
          const runAgent = async () => {
            const gp = buildPassages(hits, { budget: 2400, perPage: 1 });
            const head = [
              sessionHint(),
              `FRÅGAN TOLKAD SOM: ${thought.summary}`,
              subject ? `ÄMNE: ${subject.label}${topicData ? '\n' + fitLines(topicData.text, 1700) : ''}` : '',
              going && fault ? caseText(going) : '',
              solvedBefore && solvedBefore.ok ? 'TIDIGARE LÖSNINGAR (sparade av kollegor, senaste ordet har manualen):\n' + fitLines(solvedBefore.text, 1100) : '',
              seen ? 'BILDEN (beskriven av en annan modell):\n' + seen : '',
              factText.length ? 'MODELLENS FAKTA (ur Maskinparks modelldata, svara med dessa och nämn modellen):\n' + factText.join('\n') : '',
              plan.summary ? 'TIDIGARE SAMTAL (sammanfattning av det som sagts före meddelandena nedan):\n' + plan.summary : '',
              gp.length ? 'MANUALUTDRAG (citera som [MODELL s.N]):\n' + gp.map((p) => `${p.label} ${p.text}`).join('\n---\n') : (skipManuals ? '' : 'MANUALUTDRAG: inga träffar i de inlästa manualerna.'),
              catalog ? 'ARTIKELKATALOG (träffar):\n' + catalog.slice(0, 600) : '',
            ].filter(Boolean).join('\n\n');
            const context = head + '\n\n' + fitLines(fleet.text, Math.max(900, 5000 - head.length));
            const personal = getPersonalKey(); const rounds = []; const found = [];
            const args = { messages: convo, context, model: getModel(), effort: getEffort(), actions: wantsActions(text, history.slice(0, -1)), agent: true };
            for (;;) {
              say(rounds.length ? 'Sätter ihop svaret…' : 'Tänker…');
              let out;
              try { out = personal ? await askDirect({ key: personal, ...args, rounds, signal }) : await api.assistant.chat({ ...args, rounds }); }
              catch (e) {
                if (state.stopped || (e && e.name === 'AbortError')) throw new Stopped();
                if (e && e.quota) { quota = e.quota; drawQuota(); } else loadQuota();
                return { out: null, note: e.message || 'Assistenten kunde inte nås.', found, data: context };
              }
              if (state.stopped) throw new Stopped();
              if (out.quota) { quota = out.quota; drawQuota(); }
              if (out.fellBack) args.model = out.model;                                    // the one that answered goes on: the first choice is full or not there
              const old = out.reply ? searchRequest(out.reply) : '';                        // asked for a search the old way
              const p = out.plan || (old ? { tanke: '', steg: [{ verktyg: 'manual', varfor: 'söker vidare', fraga: old }] } : null);
              if (!p || rounds.length >= MAX_ROUNDS) {
                const info = modelInfo(out.model); if (!out.quota) loadQuota();
                return { out: old || !out.reply ? { ...out, reply: 'Jag hittar inte svaret i det jag kan slå upp. Prova med andra ord, eller säg vilken modell det gäller.' } : out, found, data: [context, ...rounds.map((r) => r.results)].join('\n'), note: out.fellBack ? `Svarade med ${info ? info.label : out.model} eftersom den först valda modellen inte var tillgänglig eller hade slut på gratiskvot.` : '' };
              }
              if (p.tanke) think.summary = p.tanke;
              const rows = p.steg.map((s) => ({ label: stepLabel(s), why: s.varfor, detail: '', busy: true })); think.steps.push(...rows);
              say(rows.length > 1 ? `Gör ${rows.length} uppslag…` : 'Slår upp…');
              const results = await Promise.all(p.steg.map(async (s, i) => { const r = await lookup(s); Object.assign(rows[i], { busy: false, answers: r.ok, detail: r.detail }); say('Slår upp…'); return r; }));
              if (state.stopped) throw new Stopped();
              results.forEach((r) => found.push(...(r.hits || [])));
              rounds.push({ plan: p, results: joinResults(p.steg, results) });
            }
          };

          // the on-device model: a small window, so fewer passages; it may ask for read-only lookups (tools)
          const runLocal = async () => {
            say('Startar offline-modellen…');
            await LLM.loadModel({ onProgress: (p) => say(`Startar offline-modellen… ${Math.round((p.progress || 0) * 100)} %`) });
            say('Skriver svar…');
            const lp = buildPassages(hits, { budget: LOCAL_LIMITS.passageChars, perPage: 1 });
            const tools = {
              sok_manual: ({ fraga, modell }) => { const asked1 = modell && rag.has(String(modell).toUpperCase()) ? String(modell).toUpperCase() : null; const group = items.items.length ? near().filter((c) => rag.has(c)) : null; const m = asked1 && (!group || group.includes(asked1)) ? asked1 : group; return buildPassages(rag.search(fraga, { model: m, k: 4 }), { budget: 1600, perPage: 1 }).map((p) => `${p.label} ${p.text}`).join('\n---\n') || 'Inga träffar.'; },
              sok_artikel: async ({ fraga }) => (await catalogOf(fraga)) || 'Inga träffar.',
              maskinstatus: ({ nummer }) => fleet.lines.get(String(nummer).toUpperCase()) || 'Okänt maskinnummer.',
              visa_sida: ({ modell, sida }) => (manualCodes.includes(String(modell).toUpperCase()) ? `Länk till sidan: [${String(modell).toUpperCase()} s.${sida}]` : 'Okänd manual.'),
            };
            const r = await LLM.askAssistant(text, lp, tools, { history: convo, catalog, fleet: fleet.short, onToken: (t) => say(t) });
            return { out: r.text ? { reply: r.text, model: 'offline' } : null, note: r.text ? (r.trimmed ? 'Svaret bygger på en förkortad bakgrund: den lokala modellen har ett litet fönster.' : '') : 'Offline-modellen gav inget svar.' };
          };

          let out = null; let note = ''; let data = ''; let via = images.length ? 'groq' : pickBackend();          // the on-device model cannot see
          if (via === 'local') {
            try { ({ out, note } = await runLocal()); }
            catch (e) { logger.error('Offline-modellen:', e); note = `Offline-modellen kunde inte köras (${e && e.message ? e.message : 'okänt fel'}).`; }
            if (!out && groqOk()) { const g = await runAgent(); out = g.out; data = g.data; hitsUsed = [...g.found, ...hits]; note = `${note} Använde Groq i stället.${g.note ? ' ' + g.note : ''}`.trim(); via = 'groq'; }
          } else if (via === 'groq') { const g = await runAgent(); ({ out, note, data } = g); hitsUsed = [...hits, ...g.found]; }
          else note = factAnswer.length ? 'Ingen AI är inställd - svaret är hämtat direkt ur modellens fakta.' : 'Ingen AI är inställd - här är de bästa träffarna i manualerna.';
          if (state.stopped) return;
          think.steps.forEach((x) => { delete x.busy; x.detail = String(x.detail || '').slice(0, 220); });
          const passages = buildPassages(hitsUsed, { budget: 4800, perPage: 1 });

          const used = passages.slice(0, 5).map((p) => ({ model: p.model, page: p.page, snippet: snippet(p.text, text, 220) }));
          const parts = out && out.reply ? splitNext(out.reply) : null; const asked1 = parts ? splitChoices(parts.text) : null; const proposed = asked1 ? extractActions(asked1.text) : null;
          // what the answer says against what it had to go on: this question's data and what was said before, without what was in doubt already
          const before = history.slice(-9, -1).map((m) => (m.check ? m.check.bad.reduce((t, b) => t.split(b.text).join(' '), m.content) : m.role === 'user' || m.text ? `${m.content}\n${m.see || ''}` : ''));
          const check = proposed && data ? checkAnswer(proposed.text, { data, said: [text, ...before], machines: fleet.machines, models: models.map((m) => m.code) }) : null;
          if (out && out.reply) history.push({ role: 'assistant', think, t: Date.now(), content: proposed.text || (proposed.actions.length ? 'Så här kan vi göra:' : 'Jag har inget svar på det.'), text: true, via, next: asked1.choices.length ? [] : parts.next, choices: asked1.choices, ...(fault ? { fault: { problem: going ? going.problem : text, number: subject && subject.step && subject.step.maskin || '' }, ...(asked1.choices.length || going ? { step } : {}) } : {}), ...(check ? { check } : {}), acts: proposed.actions.map((a) => ({ a, state: 'open', msg: '' })), cites: citationsIn(proposed.text), items: wantsChecklist(text) ? listItems(proposed.text) : [], draft: wantsMessage(text), note });
          else {
            const fleetQ = /maskin|\binne\b|ledig|tillgäng|bokad|försen|service|besiktn|status/i.test(text);
            const lead = via === 'search' ? '' : 'Jag fick inget AI-svar just nu';
            if (seen) { history.push({ role: 'assistant', think, via, t: Date.now(), content: 'Jag fick inget AI-svar just nu, men det här såg jag på bilden:\n' + seen, passages: used, note }); return; }
            // a question about the machines is answered from the machine data even when no AI answered (and the manual hits, if any, come after it)
            const body = factAnswer.length ? 'Så här står det i modellens fakta:\n' + factAnswer.map((l) => '• ' + l).join('\n') + (used.length ? '\n\nOch det här hittade jag i manualerna:' : '') : fleetQ ? 'Så här ser maskinläget ut just nu:\n' + fleet.short.slice(0, 1400) + (used.length ? '\n\nDet här hittade jag i manualerna:' : '') : (used.length ? 'Det här hittade jag i manualerna:' : 'Jag hittade inget om det i de inlästa manualerna.');
            history.push({ role: 'assistant', think, via, content: lead ? `${lead} - ${body.charAt(0).toLowerCase()}${body.slice(1)}` : body, passages: used, note });
          }
      }

      // ---- controls -------------------------------------------------------------------------------------------------------------------
      $('#f', root).addEventListener('submit', (e) => { e.preventDefault(); if (busy) { if (stopNow) stopNow(); return; } ask(q.value); });
      // words the dictation was unsure of: tap to change, X to leave as it was
      function drawHeard() {
        const box = $('#heard', root); box.classList.toggle('hidden', !heard.length);
        box.innerHTML = heard.length ? '<span class="muted small">Menade du:</span>' + heard.map((w, i) => `<span class="heard-w"><button type="button" class="chip" data-act="word-ok" data-i="${i}" title="Byt till ${esc(w.to)}"><s>${esc(w.from)}</s> <b>${esc(w.to)}</b> <small>${Math.round(w.score * 100)} %</small></button><button type="button" class="icon-btn" data-act="word-no" data-i="${i}" aria-label="Behåll ${esc(w.from)}" title="Behåll ${esc(w.from)}">${asHtml(icon('close', 14))}</button></span>`).join('') : '';
      }
      // "Det löste felet": which machine, what was wrong, what solved it -> an entry in that machine's service log
      async function saveFix(i) {
        const m = history[i]; if (!m || !m.fault) return;
        const machines = await api.machines.list(); const talk = history.slice(Math.max(0, i - 20), i + 1).map((x) => `${x.om || ''} ${x.role === 'user' ? x.content : ''}`).join(' ');
        const guess = m.fault.number || mentionedMachines(talk, machines.map((x) => x.number))[0] || ''; const code = itemsOfConversation(talk, [], models).items[0];
        const sorted = [...machines].sort((a, b) => (b.model_code === code) - (a.model_code === code) || a.number.localeCompare(b.number, 'sv', { numeric: true }));
        const pick = guess || (sorted.filter((x) => x.model_code === code).length === 1 ? sorted[0].number : '');
        await openDialog({
          body: html`<h2>Vad löste felet?</h2><p class="muted" style="margin:0">Det sparas i maskinens servicelogg, och jag tipsar om det nästa gång något liknande händer.</p>
            <form id="fixf" class="stack" style="gap:14px">
              <label class="field"><span>Maskin</span><select name="number" required><option value="">Välj maskin</option>${sorted.map((x) => html`<option value="${x.number}" ${x.number === pick ? 'selected' : ''}>${x.number}${x.name ? ' · ' + x.name : ''}</option>`)}</select></label>
              <label class="field"><span>Felet</span><input type="text" name="problem" maxlength="300" required value="${m.fault.problem}"></label>
              <label class="field"><span>Det här löste det</span><textarea name="solution" rows="3" maxlength="1500" required autofocus placeholder="t.ex. Bytte kolvtätningen 714.842 och luftade systemet"></textarea></label>
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara lösningen</button></div></form>`,
          onSubmit: async (form, c) => {
            const v = formField(form);
            try {
              const msg = await runAction({ action: 'record_fix', number: v.number, problem: v.problem, solution: v.solution }, ctx);
              m.solved = true; history.push({ role: 'user', content: `Det löste sig: ${v.solution}`, t: Date.now() }, { role: 'assistant', text: true, content: msg, t: Date.now() }); saveChat(history); c.close(); draw();
            } catch (e) { toast(e.message || 'Det gick inte att spara.', { error: true }); }
          },
        });
      }
      // pictures: from the camera or gallery, pasted, or dropped on the page
      function drawPics() {
        const box = $('#pics', root); box.classList.toggle('hidden', !pics.length);
        box.innerHTML = pics.map((x, i) => `<span class="chat-pic"><img src="${x.thumb}" alt="Bilden som skickas"><button type="button" class="icon-btn" data-act="nopic" data-i="${i}" aria-label="Ta bort bilden">${asHtml(icon('close', 14))}</button></span>`).join('') + (pics.length ? '<span class="muted small">Bilden skickas till Groq för att läsas av. Undvik människor och känsliga uppgifter.</span>' : '');
      }
      async function addPics(files) {
        const list = [...files].filter((f) => /^image\//.test(f.type)); if (!list.length) return;
        if (!groqOk()) return toast('Bilder kan bara läsas när en Groq-nyckel är inställd.', { error: true });
        if (pics.length + list.length > MAX_IMAGES) toast(`Högst ${MAX_IMAGES} bilder åt gången.`);
        for (const f of list.slice(0, MAX_IMAGES - pics.length)) try { pics.push(await prepareImage(f, { photoSide: 1280, thumbSide: 220, photoChars: 1_300_000, thumbChars: 24_000 })); } catch (e) { toast(e.message || 'Bilden kunde inte användas.', { error: true }); }
        drawPics(); q.focus();
      }
      $('#picfile', root).addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; addPics(f); });
      q.addEventListener('paste', (e) => { const f = [...((e.clipboardData && e.clipboardData.files) || [])]; if (f.length) { e.preventDefault(); addPics(f); } });
      const shell = $('#shell', root);
      shell.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
      shell.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addPics(e.dataTransfer.files); } });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); ask(q.value); } });
      q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = Math.min(140, q.scrollHeight) + 'px'; });

      async function openSettings() {
        const fmt = (n) => (n ? `${n} GB` : 'okänd storlek');
        const llmBox = (dlg) => {
          const box = dlg.querySelector('#llmbox'); if (!box) return;
          let h;
          if (!local.configured) h = '<p class="muted">Ingen offline-modell är inställd. En utvecklare lägger in den (se ml/README.md); tills dess används Groq.</p>';
          else if (!local.webgpu) h = `<p class="muted">${esc(local.reason || 'Den här enheten stöder inte WebGPU.')} Assistenten använder Groq i stället.</p>`;
          else if (local.downloaded) h = `<p><b>Offline-modellen finns på den här enheten</b> och används först. Frågor lämnar inte enheten.</p><div class="row wrap"><button class="btn danger" data-act="llm-del">Ta bort från enheten</button></div>`;
          else h = `<p class="muted">Kör assistenten helt på din enhet - gratis och utan att frågor skickas någonstans. Hämtas en gång (cirka ${esc(fmt(local.sizeGB))}); använd Wi-Fi.${local.device && local.device.weak ? ' <b>Den här enheten verkar ha lite minne - modellen kan bli seg eller krascha. Groq fungerar som reserv.</b>' : ''}</p><div class="row wrap"><button class="btn primary" data-act="llm-dl">Ladda ner offline-modellen</button></div><div class="progress hidden" id="llmbar" style="margin-top:8px"><i style="width:0%"></i></div><div class="muted" id="llmtxt"></div>`;
          box.innerHTML = h;
        };
        await openDialog({
          body: html`<div class="row"><h2 class="grow">Assistentens inställningar</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            <p class="muted">Sökningen i manualerna fungerar alltid och kostar ingenting. Svaren skrivs först av offline-modellen (om den är nedladdad), annars av Groq.</p>
            <div class="card flat"><h3>Offline-modell (på din enhet)</h3><div id="llmbox" style="margin-top:6px"></div></div>
            <label class="field"><span>Vilken motor ska användas?</span><select id="bk"><option value="auto" ${getBackendPref() === 'auto' ? 'selected' : ''}>Automatiskt: offline först, Groq som reserv</option><option value="local" ${getBackendPref() === 'local' ? 'selected' : ''}>Helst offline</option><option value="groq" ${getBackendPref() === 'groq' ? 'selected' : ''}>Helst Groq</option></select></label>
            <div class="card flat"><h3>Min egen Groq-nyckel (reserv)</h3>
              <p class="muted" style="margin:4px 0 8px">Sparas bara i den här webbläsaren och skickas bara till Groq. Skaffa en gratis på console.groq.com. ${getPersonalKey() ? html`<b>En nyckel är sparad.</b>` : ''}</p>
              <form id="kf" class="row wrap"><label class="field grow" style="min-width:200px"><span class="sr">Groq-nyckel</span><input type="password" name="k" placeholder="gsk_…" autocomplete="off" maxlength="200"></label>
                <button class="btn primary" type="submit">Spara</button>${getPersonalKey() ? html`<button type="button" class="btn danger" data-act="rmkey">Ta bort</button>` : ''}</form></div>
            <div class="card flat"><h3>Gratiskvot</h3><p class="muted" style="margin:4px 0 0">Groqs gratisplan ger varje nyckel (Groq-konto) 1 000 frågor per dygn och 10 frågor i minuten, för alla modeller tillsammans, och varje modell 200 000 tokens per dygn. Flera konton läggs ihop. Alla i appen delar på samma kvot. Modell och tänkenivå väljer du ovanför frågefältet; med <b>Auto</b> används den bästa modellen först och nästa tar över när den är full eller inte svarar. En fråga som kräver flera uppslag, eller en bild, använder mer av kvoten, och det gör även mer tankearbete. Mätaren överst visar vad som är kvar idag.</p></div>
            <p class="muted">${status.shared ? 'En delad Groq-nyckel är inställd av en administratör - du behöver ingen egen.' : 'Ingen delad Groq-nyckel är inställd. En administratör kan lägga in en under Admin > AI.'}</p>
            <p class="muted">Integritet: med Groq skickas din fråga, bilder du lägger till, utdrag ur manualerna, artiklar och maskindata (nummer, status, anteckningar, servicelogg) till Groq. Bilderna sparas inte på servern. Med offline-modellen skickas inget. Skriv inga personuppgifter.</p>
            <div class="actions"><button class="btn primary" data-act="close">Klar</button></div>`,
          on: {
            rmkey: (el, e, c) => { clearPersonalKey(); toast('Nyckeln är borttagen'); c.close(); loadQuota(); },
            'llm-dl': async (el, e, c) => {
              const bar = c.dlg.querySelector('#llmbar'); const txt = c.dlg.querySelector('#llmtxt'); el.disabled = true; bar.classList.remove('hidden');
              try {
                await LLM.loadModel({ onProgress: (p) => { bar.firstElementChild.style.width = `${Math.round((p.progress || 0) * 100)}%`; txt.textContent = `${Math.round((p.progress || 0) * 100)} % - ${p.text || ''}`.slice(0, 160); } });
                local.downloaded = true; local.ready = true; toast('Offline-modellen är klar'); llmBox(c.dlg); setMode();
              } catch (err) { el.disabled = false; txt.textContent = `Det gick inte: ${err && err.message ? err.message : 'okänt fel'}`.slice(0, 200); logger.error('Nedladdning av modellen:', err); }
            },
            'llm-del': async (el, e, c) => {
              if (!(await confirmDialog({ title: 'Ta bort offline-modellen från den här enheten?', text: 'Du kan ladda ner den igen senare.', ok: 'Ta bort', danger: true }))) return;
              try { await LLM.deleteModel(); local.downloaded = false; local.ready = false; toast('Modellen är borttagen'); llmBox(c.dlg); setMode(); } catch (err) { toast(err.message || 'Det gick inte', { error: true }); }
            },
          },
          onOpen: (dlg) => {
            llmBox(dlg);
            dlg.querySelector('#bk').addEventListener('change', (e) => { setBackendPref(e.target.value); setMode(); });
            dlg.querySelector('#kf').addEventListener('submit', (e) => {
              e.preventDefault(); const v = e.target.elements.k.value.trim();
              if (!looksLikeGroqKey(v)) return toast('Det där ser inte ut som en Groq-nyckel (börjar med gsk_).', { error: true });
              setPersonalKey(v); e.target.elements.k.value = ''; toast('Nyckeln är sparad i den här webbläsaren'); setMode(); loadQuota();
            });
          },
        });
        setMode();
      }

      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SR) $('#mic', root).classList.remove('hidden');
      delegate(root, {
        quick: (el) => ask(QUICK_PROMPTS[Number(el.dataset.i)].text),
        choice: (el) => ask(history[Number(el.dataset.i)]?.choices?.[Number(el.dataset.j)]),
        recheck: (el) => { const c = history[Number(el.dataset.i)]?.check; if (c && c.bad.length) ask(recheckQuestion(c)); },
        solved: (el) => saveFix(Number(el.dataset.i)),
        topicask: (el) => about && ask(about.ask[Number(el.dataset.i)]),
        notopic: () => { about = null; window.history.replaceState(window.history.state, '', '#/assistent'); draw(); },
        'word-ok': (el) => { const w = heard[Number(el.dataset.i)]; const t = w && acceptWord(q.value, w); if (t !== null && t !== undefined) { q.value = t; q.dispatchEvent(new Event('input')); } heard = heard.filter((x) => x !== w); drawHeard(); },
        'word-no': (el) => { heard.splice(Number(el.dataset.i), 1); drawHeard(); },
        next: (el) => ask(history[Number(el.dataset.i)]?.next?.[Number(el.dataset.j)]),
        pic: () => $('#picfile', root).click(),
        nopic: (el) => { pics.splice(Number(el.dataset.i), 1); drawPics(); },
        'act-no': (el) => { const x = history[Number(el.dataset.i)]?.acts?.[Number(el.dataset.j)]; if (!x) return; x.state = 'no'; saveChat(history); draw(); },
        'act-ok': async (el) => {
          const x = history[Number(el.dataset.i)]?.acts?.[Number(el.dataset.j)]; if (!x || x.state === 'running') return;
          x.state = 'running'; draw();
          try { x.msg = await runAction(x.a, ctx); x.state = 'done'; snap.at = 0; }     // the fleet snapshot is stale after a change
          catch (e) { x.state = 'failed'; x.msg = (e && e.message) || 'Okänt fel.'; logger.error('Handling:', e); }
          saveChat(history); draw();
        },
        clear: async () => { if (!history.length || await confirmDialog({ title: 'Rensa samtalet?', ok: 'Rensa' })) { history = []; saveChat(history); draw(); } },
        copy: async (el) => { const m = history[Number(el.dataset.i)]; try { await navigator.clipboard.writeText(m.content); toast('Kopierat'); } catch { toast('Kunde inte kopiera', { error: true }); } },
        tpl: async (el) => {
          const m = history[Number(el.dataset.i)];
          try { await api.inspections.saveTemplate({ name: ('AI-förslag ' + todayStockholm()).slice(0, 80), kind: 'other', items: m.items }); toast('Sparad som besiktningsmall - den kan ändras i 24 timmar'); }
          catch (e) { toast(e.message, { error: true }); }
        },
        mic: () => {
          if (recog) { recog.stop(); return; }
          recog = new SR(); recog.lang = 'sv-SE'; recog.interimResults = true; recog.continuous = false; recog.maxAlternatives = 4;
          let results = [];
          const btn = $('#mic', root); btn.classList.add('on');
          recog.onresult = (ev) => { results = [...ev.results]; q.value = results.map((r) => r[0].transcript).join(' '); q.dispatchEvent(new Event('input')); };
          recog.onerror = () => toast('Mikrofonen kunde inte användas.', { error: true });
          recog.onend = async () => {
            btn.classList.remove('on'); recog = null;
            const spoken = q.value;
            // read again with our machines and words in mind: the certain ones are written right, the doubtful ones are asked about below
            if (spoken.trim() && results.length) {
              const machines = snap.machines.length ? snap.machines : (await api.machines.list().catch(() => [])).map((m) => m.number); if (!alive || q.value !== spoken) return;
              const others = [1, 2, 3].map((k) => results.map((r) => (r[k] || r[0]).transcript).join(' ')).filter((t) => t !== spoken);
              const r = readDictation(spoken, { codes: models.map((m) => m.code), machines, alternatives: others });
              q.value = r.text; heard = r.asks; drawHeard(); q.dispatchEvent(new Event('input'));
            }
            if (alive && q.value.trim().length > 2) q.focus(); };
          try { recog.start(); } catch { recog = null; btn.classList.remove('on'); }
        },
        settings: () => openSettings(),
        dl: () => openSettings(),
      });
      return () => { alive = false; stopFit(); if (recog) { try { recog.abort(); } catch { /* done */ } } };
    },
  };
}
