// Assistent: ask about the fleet and the manuals in plain Swedish, by typing or talking.
//
// How an answer is made (free to run - the only metered step is the optional language model):
//   1. SEARCH: the question is matched against the manuals' text (BM25 + a sv/en/de glossary, in this browser) and the product
//      catalogue; the best passages, labelled "[IC325 s.161]", are picked. No key, no server, no cost.
//   2. FLEET: a compact snapshot of machines, availability, what is due, bookings and open inspections (only what you may already see).
//   3. ANSWER: if a Groq key is available (the shared one on the server, or your own), the model writes the answer from 1 + 2 and
//      cites pages; the page links open the manual at that page. With no key - or when the free limit is hit - the best passages are
//      shown directly, so the assistant never goes silent.
// The assistant never changes anything by itself. It can PROPOSE what a person can do by hand - book a machine, record a service, set where
// a machine stands, start an inspection, message a colleague, put parts on the order list, open a page or call - as cards that do nothing
// until "Bekräfta" is pressed (modules/assistant-actions.js validates each one, js/assistant-run.js runs it with the person's own rights and
// the database audit-logs it). It can also draft a checklist (you decide to save it) and message drafts (you send them from your own app).
import { html, raw, delegate, $, fitHeight, uid } from '../util.js';
import { icon, openDialog, toast, confirmDialog } from '../ui.js';
import { sharedRagStore } from '../rag-store.js';
import { itemsOfConversation, family, manualsOf } from '../../modules/manual-relations.js';
import { askDirect, getPersonalKey, setPersonalKey, clearPersonalKey, getModel, setModel, getEffort, setEffort, personalQuota, getBackendPref, setBackendPref, MODEL_CATALOG, EFFORTS, AUTO, modelInfo, looksLikeGroqKey } from '../assistant-client.js';
import { quotaSummary } from '../../supabase/functions/_shared/assistant-core.js';
import { extractActions, describeAction } from '../../modules/assistant-actions.js';
import { runAction } from '../assistant-run.js';
import * as LLM from '../local-llm.js';
import { LOCAL_LIMITS } from '../../modules/llm-tools.js';
import { buildContext, mentionedMachines, mentionedModels, citationsIn, renderChat, listItems, wantsMessage, wantsChecklist, QUICK_PROMPTS } from '../../modules/assistant.js';
import { buildPassages, snippet } from '../../modules/rag.js';
import { makePlan, runPlan, factLines, matchTasks, SOURCES } from '../../modules/assistant-plan.js';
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
const saveChat = (m) => { try { localStorage.setItem(chatKey(), JSON.stringify(m.slice(-200))); } catch { /* not remembered */ } };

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

  return {
    title: 'Assistent',
    html: html`<div class="chat-shell" id="shell">
      <div class="pdf-bar"><div class="grow"><h1 style="font-size:20px">Assistent</h1><div class="muted" id="mode"></div><div class="quota" id="quota" aria-live="polite"></div><button class="btn text hidden" id="dl" data-act="dl" style="padding:0;height:auto;min-height:0">Ladda ner offline-assistenten</button></div>
        <button class="icon-btn" data-act="clear" aria-label="Rensa samtalet" title="Rensa samtalet">${icon('close')}</button>
        <button class="icon-btn" data-act="settings" aria-label="Inställningar" title="Inställningar">${icon('settings')}</button></div>
      <div class="chat-scroll" id="chat" aria-live="polite"></div>
      <div class="chips" id="chips"></div>
      <div class="ai-bar" id="aibar"></div>
      <form class="chat-input" id="f"><textarea name="q" id="q" rows="1" maxlength="1500" placeholder="Ställ en fråga…" aria-label="Din fråga"></textarea>
        <button type="button" class="icon-btn hidden" id="mic" data-act="mic" aria-label="Tala" title="Tala">${icon('mic')}</button>
        <button class="btn primary" type="submit" id="send" aria-label="Skicka">${icon('next', 20)}</button></form>
    </div>`,

    mount(root) {
      const stopFit = fitHeight($('#shell', root), { minHeight: 380 });
      const chat = $('#chat', root); const q = $('#q', root); const send = $('#send', root);
      let history = messages; let busy = false; let alive = true; let recog = null;
      const known = () => ({ machines: snap.machines, manuals: manualCodes });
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
      const bubble = (m, i) => {
        if (m.role === 'user') return `<div class="msg me"><div class="bub">${raw(renderChat(m.content, known())).__raw}</div></div>`;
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
        const thinking = m.think && m.think.steps ? `<details class="think"><summary>Så tänkte jag</summary><div class="think-sum">${esc(m.think.summary)}</div><ol>${m.think.steps.map((s) => `<li class="${s.skipped ? 'skip' : s.answers ? 'yes' : ''}"><b>${esc(s.label)}</b> ${esc(s.detail)}</li>`).join('')}</ol></details>` : '';
        const actions = [
          `<button class="btn text" data-act="copy" data-i="${i}">Kopiera</button>`,
          m.items && m.items.length >= 3 ? `<button class="btn text" data-act="tpl" data-i="${i}">Spara som besiktningsmall</button>` : '',
          m.draft ? `<a class="btn text" href="mailto:?subject=${encodeURIComponent('Maskinpark')}&body=${encodeURIComponent(m.content.slice(0, 1500))}">E-post</a><a class="btn text" href="sms:?&body=${encodeURIComponent(m.content.slice(0, 600))}">SMS</a>` : '',
        ].join('');
        return `<div class="msg"><div class="bub ai">${m.text ? raw(renderChat(m.content, known())).__raw : esc(m.content)}${m.note || m.via ? `<div class="muted" style="margin-top:6px">${m.via === 'local' ? 'Offline-modell · ' : m.via === 'groq' ? 'Groq · ' : ''}${esc(m.note || '')}</div>` : ''}
          ${thinking}${passages ? `<div class="pcards">${passages}</div>` : ''}${cites.length ? `<div class="row wrap" style="margin-top:8px">${cites.map((c) => `<a class="chip on" href="#/manual/${encodeURIComponent(c.model)}?p=${c.page}">${esc(c.model)} s.${c.page}</a>`).join('')}</div>` : ''}
          ${cards}
          <div class="row wrap" style="margin-top:4px">${actions}</div></div></div>`;
      };
      const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
      const draw = () => {
        const withDays = (m, i) => ((i === 0 || (m.t && history[i - 1].t && m.t - history[i - 1].t > SESSION_GAP_MS) || (i === 0 && m.t)) && m.t ? `<div class="day-sep" title="Äldre samtal minns assistenten i sammanfattad form"><span>${esc(dayLabel(m.t))}</span></div>` : '') + bubble(m, i);
        chat.innerHTML = history.length ? history.map(withDays).join('') : `<div class="empty"><h2>Fråga om maskinerna och manualerna</h2><p>Jag kan svara på vad som är ledigt eller försenat, hitta rätt sida i manualen, föreslå checklistor och skriva utkast till meddelanden. Jag ändrar aldrig något själv.</p></div>`;
        $('#chips', root).innerHTML = history.length ? '' : QUICK_PROMPTS.map((p, i) => `<button class="chip" data-act="quick" data-i="${i}">${esc(p.label)}</button>`).join('');
        chat.scrollTop = chat.scrollHeight;
      };
      const typing = (t) => { let el = $('#typing', chat); if (!t) { if (el) el.remove(); return; } if (!el) { el = document.createElement('div'); el.id = 'typing'; el.className = 'msg'; chat.appendChild(el); } el.innerHTML = `<div class="bub ai muted">${esc(t)}</div>`; chat.scrollTop = chat.scrollHeight; };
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
      async function ask(text) {
        text = String(text || '').trim(); if (!text || busy) return;
        busy = true; send.disabled = true; q.value = ''; q.style.height = '';
        history.push({ role: 'user', content: text, t: Date.now() }); draw();
        try {
          typing('Läser maskindata…');
          const fleet = await snapshot();
          // PLAN FIRST: what kind of answer is wanted, and where is it found? Only then look - and stop at the first source that answers.
          const thought = makePlan(text, models);
          typing(thought.summary);
          const looked = {};                                           // the catalogue lines, found when the plan reaches that step
          const run = await runPlan(thought, {
            fakta: async () => { const f = factLines(models, thought.models, thought.aspects); return { found: f.length > 0, answers: thought.aspects.length > 0 && f.length > 0, lines: f.map((x) => `${x.model}: ${x.text}`), detail: f.length ? f.map((x) => `${x.model}: "${x.text}"`).join(' ') : 'Inget om det i modellens fakta.' }; },
            service: async () => {
              const lines = [];
              for (const code of thought.models.slice(0, 2)) { const tasks = await api.service.tasks(code).catch(() => []); for (const h of matchTasks(tasks, text, (t) => t.kind === 'first' ? '' : describeInterval({ kind: t.kind, days: t.every_days, months: t.every_months, hours: t.every_hours }))) lines.push(`${code}: ${h.task}${h.interval ? ' (' + h.interval + ')' : ''}`); }
              return { found: lines.length > 0, answers: thought.intent === 'service' && lines.length > 0, lines, detail: lines.length ? lines.slice(0, 4).join(' · ') : 'Ingen servicepunkt som passar.' };
            },
            manual: async () => ({ found: true, detail: 'Söker i manualerna.' }),                                   // done below, when the manuals are read
            katalog: async () => { looked.catalog = await catalogOf(text); return { found: !!looked.catalog, detail: looked.catalog ? 'Hittade artiklar.' : 'Inga artiklar.' }; },
            maskindata: async () => ({ found: true, answers: thought.intent === 'status', detail: 'Läser maskinläget.' }),
          }, (s, st) => { if (st === 'start') typing(`${SOURCES[s].label}…`); });
          let skipManuals = !!run.answeredBy && run.answeredBy !== 'manual';        // an earlier step had the answer: no manual is read or searched
          const factText = [...((run.results.fakta && run.results.fakta.lines) || []), ...((run.results.service && run.results.service.lines) || [])];
          const factAnswer = run.answeredBy === 'fakta' || run.answeredBy === 'service' ? factText : [];        // what can be shown as THE answer when no AI answers
          const asked = mentionedModels(text, manualCodes);
          // which manuals: those of the item asked about, and its relatives (modules/manual-relations.js). Only a question naming nothing reads all.
          let about = itemsOfConversation(text, history.slice(0, -1).filter((m) => m.role === 'user').map((m) => m.content), models);
          const own = () => manualsOf(about.items, models, docRows);
          const near = () => manualsOf(family(about.items), models, docRows);
          const toLoad = about.items.length ? near() : manualCodes;
          const need = toLoad.filter((c) => !rag.has(c));
          const readManuals = (codes) => rag.load(codes, (code, p) => typing(`Läser in manualen ${code}… ${Math.round(p * 100)} %`));
          if (!skipManuals) {
            if (need.length) typing(`Läser in manualen ${need.join(', ')}…`);
            await readManuals(toLoad);
            typing('Söker i manualerna…');
          }
          // the item's own manuals first, its relatives' when that was not enough, never the others'
          const find = (words) => {
            if (!about.items.length) return rag.search(words, { k: 10 });
            const mine = own().filter((c) => rag.has(c)); const group = near().filter((c) => rag.has(c));
            const hit = rag.search(words, { model: mine.length ? mine : group, k: 10 });
            return mine.length && hit.length < 3 ? [...hit, ...rag.search(words, { model: group, k: 10 }).filter((h) => !hit.some((x) => x.doc === h.doc))].slice(0, 10) : hit;
          };
          // machine numbers and model codes say WHICH manual (already chosen above) - left in the search text they would only add noise
          let sq = text;
          for (const code of [...mentionedMachines(text, fleet.machines), ...asked]) sq = sq.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
          sq = sq.replace(/\s+/g, ' ').trim() || text;
          // a short follow-up ("och den andra?") is searched together with the question before it; a weak result in one manual widens to all of them
          const sqf = followUpQuery(sq, history.slice(0, -1));
          let hits = skipManuals ? [] : find(sqf);
          // the item was only carried over from an earlier question and its manuals have nothing: the talk has moved on, so look everywhere
          if (!skipManuals && !hits.length && about.items.length && about.inherited) { about = { items: [], inherited: false }; await readManuals(manualCodes); hits = find(sqf); }
          let hitsUsed = hits;
          const mt = run.trace.find((x) => x.source === 'manual' && !x.skipped);
          if (mt) { mt.found = hits.length > 0; mt.answers = hits.length > 0; mt.detail = hits.length ? `${hits.length} träffar${about.items.length ? ' för ' + about.items.join(', ') : ''}.` : about.items.length ? `Inget om det i manualerna för ${about.items.join(', ')}.` : 'Inga träffar i de inlästa manualerna.'; }
          const think = { summary: thought.summary, steps: run.trace.map((x) => ({ label: x.label, detail: x.detail, answers: x.answers, skipped: !!x.skipped })) };
          // what goes to the model: the latest part of THIS session word for word, everything older as a short digest, and a hint about now
          const plan = planConversation(history, { now: Date.now() });
          const convo = plan.messages;
          const sessionHint = () => { let page = '', machine = ''; try { page = sessionStorage.getItem('mp_prev_page') || ''; machine = sessionStorage.getItem('mp_last_machine') || ''; } catch { /* none */ } return nowHint({ today: todayStockholm(), time: new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm' }), name: ctx.user && ctx.user.display_name, role: ctx.user && ctx.user.role, page, machine }); };
          const fitLines = (t, max) => (t.length <= max ? t : t.slice(0, Math.max(0, max - 20)).replace(/\n[^\n]*$/, '') + '\n(utdraget kortat)');
          const catalogOf = async (q2) => { try { const r = await api.products.search(q2); return r.exact.slice(0, 4).map((p) => `${p.part_number} | ${p.name_sv || p.name_en} | ${p.manufacturer || ''}`).join('\n'); } catch { return ''; } };
          const catalog = looked.catalog !== undefined ? looked.catalog : (run.answeredBy ? '' : await catalogOf(text));          // the catalogue is optional: an error just means no matches

          // Groq: the whole context in one request (also the backup when the offline model cannot run)
          const runGroq = async (hitList = hits, searched = false) => {
            const gp = buildPassages(hitList, { budget: 3600, perPage: 1 });
            const head = [
              sessionHint(),
              `FRÅGAN TOLKAD SOM: ${thought.summary}`,
              factText.length ? 'MODELLENS FAKTA (ur Maskinparks modelldata, svara med dessa och nämn modellen):\n' + factText.join('\n') : '',
              plan.summary ? 'TIDIGARE SAMTAL (sammanfattning av det som sagts före meddelandena nedan):\n' + plan.summary : '',
              searched ? 'Du har redan sökt en gång till: svara nu med det du har, och säg rakt ut om något saknas. Svara inte med [[SÖK ...]] igen.' : '',
              gp.length ? 'MANUALUTDRAG (citera som [MODELL s.N]; finns svaret inte här, säg det):\n' + gp.map((p) => `${p.label} ${p.text}`).join('\n---\n') : (skipManuals ? '' : 'MANUALUTDRAG: inga träffar i de inlästa manualerna.'),
              catalog ? 'ARTIKELKATALOG (träffar):\n' + catalog.slice(0, 600) : '',
            ].filter(Boolean).join('\n\n');
            // the maskinpark gets what is left of the request (the server cuts the end, so the order is: what matters most first)
            const context = head + '\n\n' + fitLines(fleet.text, Math.max(1500, 8000 - head.length));
            typing('Skriver svar…');
            const personal = getPersonalKey();
            const args = { messages: convo, context, model: getModel(), effort: getEffort(), actions: wantsActions(text, history.slice(0, -1)) };
            try {
              const out = personal ? await askDirect({ key: personal, ...args }) : await api.assistant.chat(args);
              if (out.quota) { quota = out.quota; drawQuota(); } else loadQuota();
              const info = modelInfo(out.model);
              return { out, note: out.fellBack ? `Svarade med ${info ? info.label : out.model} eftersom den först valda modellen inte var tillgänglig eller hade slut på gratiskvot.` : '' };
            } catch (e) {
              if (e && e.quota) { quota = e.quota; drawQuota(); } else loadQuota();
              return { out: null, note: e.message || 'Assistenten kunde inte nås.' };
            }
          };

          // the on-device model: a small window, so fewer passages; it may ask for read-only lookups (tools)
          const runLocal = async () => {
            typing('Startar offline-modellen…');
            await LLM.loadModel({ onProgress: (p) => typing(`Startar offline-modellen… ${Math.round((p.progress || 0) * 100)} %`) });
            typing('Skriver svar…');
            const lp = buildPassages(hits, { budget: LOCAL_LIMITS.passageChars, perPage: 1 });
            const tools = {
              sok_manual: ({ fraga, modell }) => { const asked1 = modell && rag.has(String(modell).toUpperCase()) ? String(modell).toUpperCase() : null; const group = about.items.length ? near().filter((c) => rag.has(c)) : null; const m = asked1 && (!group || group.includes(asked1)) ? asked1 : group; return buildPassages(rag.search(fraga, { model: m, k: 4 }), { budget: 1600, perPage: 1 }).map((p) => `${p.label} ${p.text}`).join('\n---\n') || 'Inga träffar.'; },
              sok_artikel: async ({ fraga }) => (await catalogOf(fraga)) || 'Inga träffar.',
              maskinstatus: ({ nummer }) => fleet.lines.get(String(nummer).toUpperCase()) || 'Okänt maskinnummer.',
              visa_sida: ({ modell, sida }) => (manualCodes.includes(String(modell).toUpperCase()) ? `Länk till sidan: [${String(modell).toUpperCase()} s.${sida}]` : 'Okänd manual.'),
            };
            const r = await LLM.askAssistant(text, lp, tools, { history: convo, catalog, fleet: fleet.short, onToken: (t) => typing(t) });
            return { out: r.text ? { reply: r.text, model: 'offline' } : null, note: r.text ? (r.trimmed ? 'Svaret bygger på en förkortad bakgrund: den lokala modellen har ett litet fönster.' : '') : 'Offline-modellen gav inget svar.' };
          };

          // the model may answer "[[SÖK ord ord]]" when the extracts do not contain the answer: we look again with ITS words and ask once more
          const runGroqSmart = async () => {
            let g = await runGroq(hits);
            const want = g.out && g.out.reply ? searchRequest(g.out.reply) : '';
            if (!want) return g;
            typing(`Söker vidare i manualerna: ${want}…`);
            if (skipManuals) { skipManuals = false; await readManuals(about.items.length ? near() : manualCodes); }          // the plan skipped them, but the model wants them after all
            const merged = []; for (const h of [...find(want), ...hits]) if (!merged.some((x) => x.doc === h.doc)) merged.push(h);
            hitsUsed = merged.slice(0, 12);
            g = await runGroq(hitsUsed, true);
            if (g.out && g.out.reply && searchRequest(g.out.reply)) g.out = { ...g.out, reply: 'Jag hittar inget om det i de inlästa manualerna. Prova att ställa frågan med andra ord, eller ange vilken modell det gäller.' };
            return g;
          };

          let out = null; let note = ''; let via = pickBackend();
          if (via === 'local') {
            try { ({ out, note } = await runLocal()); }
            catch (e) { logger.error('Offline-modellen:', e); note = `Offline-modellen kunde inte köras (${e && e.message ? e.message : 'okänt fel'}).`; }
            if (!out && groqOk()) { const g = await runGroqSmart(); out = g.out; note = `${note} Använde Groq i stället.${g.note ? ' ' + g.note : ''}`.trim(); via = 'groq'; }
          } else if (via === 'groq') { ({ out, note } = await runGroqSmart()); }
          else note = factAnswer.length ? 'Ingen AI är inställd - svaret är hämtat direkt ur modellens fakta.' : 'Ingen AI är inställd - här är de bästa träffarna i manualerna.';
          typing(null);
          const passages = buildPassages(hitsUsed, { budget: 4800, perPage: 1 });

          const used = passages.slice(0, 5).map((p) => ({ model: p.model, page: p.page, snippet: snippet(p.text, text, 220) }));
          const proposed = out && out.reply ? extractActions(out.reply) : null;
          if (out && out.reply) history.push({ role: 'assistant', think, t: Date.now(), content: proposed.text || out.reply, text: true, via, acts: proposed.actions.map((a) => ({ a, state: 'open', msg: '' })), cites: citationsIn(proposed.text || out.reply), items: wantsChecklist(text) ? listItems(out.reply) : [], draft: wantsMessage(text), note });
          else {
            const fleetQ = /maskin|\binne\b|ledig|tillgäng|bokad|försen|service|besiktn|status/i.test(text);
            const lead = via === 'search' ? '' : 'Jag fick inget AI-svar just nu';
            // a question about the machines is answered from the machine data even when no AI answered (and the manual hits, if any, come after it)
            const body = factAnswer.length ? 'Så här står det i modellens fakta:\n' + factAnswer.map((l) => '• ' + l).join('\n') + (used.length ? '\n\nOch det här hittade jag i manualerna:' : '') : fleetQ ? 'Så här ser maskinläget ut just nu:\n' + fleet.short.slice(0, 1400) + (used.length ? '\n\nDet här hittade jag i manualerna:' : '') : (used.length ? 'Det här hittade jag i manualerna:' : 'Jag hittade inget om det i de inlästa manualerna.');
            history.push({ role: 'assistant', think, via, content: lead ? `${lead} - ${body.charAt(0).toLowerCase()}${body.slice(1)}` : body, passages: used, note });
          }
        } catch (e) {
          typing(null); logger.error('Assistenten:', e);
          history.push({ role: 'assistant', content: 'Något gick fel när jag skulle svara.', note: e && e.message ? e.message : '' });
        } finally { busy = false; send.disabled = false; saveChat(history); draw(); }
      }

      // ---- controls -------------------------------------------------------------------------------------------------------------------
      $('#f', root).addEventListener('submit', (e) => { e.preventDefault(); ask(q.value); });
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
            <div class="card flat"><h3>Gratiskvot</h3><p class="muted" style="margin:4px 0 0">Groqs gratisplan ger varje nyckel (Groq-konto) 1 000 frågor per dygn och 10 frågor i minuten, för alla modeller tillsammans, och varje modell 200 000 tokens per dygn. Flera konton läggs ihop. Alla i appen delar på samma kvot. Modell och tänkenivå väljer du ovanför frågefältet; med <b>Auto</b> används den bästa modellen först och nästa tar över när den är full eller inte svarar. Mer tankearbete använder mer av kvoten. Mätaren överst visar vad som är kvar idag.</p></div>
            <p class="muted">${status.shared ? 'En delad Groq-nyckel är inställd av en administratör - du behöver ingen egen.' : 'Ingen delad Groq-nyckel är inställd. En administratör kan lägga in en under Admin > AI.'}</p>
            <p class="muted">Integritet: med Groq skickas din fråga, utdrag ur manualerna och maskindata (nummer, status, anteckningar) till Groq. Med offline-modellen skickas inget. Skriv inga personuppgifter.</p>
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
          recog = new SR(); recog.lang = 'sv-SE'; recog.interimResults = true; recog.continuous = false;
          const btn = $('#mic', root); btn.classList.add('on');
          recog.onresult = (ev) => { q.value = [...ev.results].map((r) => r[0].transcript).join(' '); q.dispatchEvent(new Event('input')); };
          recog.onerror = () => toast('Mikrofonen kunde inte användas.', { error: true });
          recog.onend = () => { btn.classList.remove('on'); recog = null; if (alive && q.value.trim().length > 2) q.focus(); };
          try { recog.start(); } catch { recog = null; btn.classList.remove('on'); }
        },
        settings: () => openSettings(),
        dl: () => openSettings(),
      });
      return () => { alive = false; stopFit(); if (recog) { try { recog.abort(); } catch { /* done */ } } };
    },
  };
}
