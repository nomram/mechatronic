// Meddelanden: chat between staff, and announcements to everyone (administrators). Left: the conversations (Alla first, then people, most recent on
// top, an unread count on each); right: the conversation as bubbles with day separators, "Nya meddelanden" where the unread start, a machine
// chip when a message is about a machine, and "Läst" under your last message once the other person has seen it. Narrow screens show one side
// at a time (the list is #/meddelanden, a conversation is #/meddelanden/<person> or #/meddelanden/alla).
// No realtime socket: while the page is open it asks for news every few seconds (not while the tab is hidden). All logic of what goes where is in
// modules/messages-view.js; the database rules (who may write, who may read) are in schema.sql, not here.
import { html, asHtml, raw, esc, delegate, $ } from '../util.js';
import { icon, toast, logoMark } from '../ui.js';
import { buildThreads, layoutThread, myCursor, theirCursor, initials, hueOf } from '../../modules/messages-view.js';
import { isoToStockholm, todayStockholm } from '../../modules/calendar-range.js';

const POLL_MS = 7000;
const hhmm = (iso) => isoToStockholm(iso).time;
const body = (t) => esc(t).replace(/\n/g, '<br>');

export async function render(ctx) {
  const { api } = ctx; const me = ctx.user.id; const isAdmin = ctx.user.role === 'admin';
  const [people, machines, first] = await Promise.all([api.messages.people(), api.machines.list().catch(() => []), api.messages.list()]);
  let data = first;
  const nameOf = (id) => (people.find((p) => p.id === id) || { name: 'Okänd' }).name;
  const machineOf = (id) => machines.find((m) => m.id === id);
  const part = ctx.parts[1] || '';
  const open = part === 'alla' ? 'all' : (people.some((p) => p.id === part && p.id !== me) ? part : '');
  let attached = '';
  if (ctx.query && ctx.query.m) { const mm = machines.find((x) => x.number === String(ctx.query.m).toUpperCase()); if (mm) attached = mm.id; }
  const seenAtOpen = open ? myCursor(data.cursors, open, me) : 0;       // the "new" divider stays where it was when you opened the chat

  const avatar = (key, name, cls = '') => key === 'all'
    ? html`<span class="av all ${cls}" aria-hidden="true">${icon('people', 20)}</span>`
    : html`<span class="av ${cls}" style="--h:${hueOf(name)}" aria-hidden="true">${initials(name)}</span>`;

  const rows = () => buildThreads(data.messages, people, me, data.cursors).map((t) => {
    const last = t.last; const mine = last && last.sender_id === me;
    const who = last ? (t.key === 'all' ? `${mine ? 'Du' : nameOf(last.sender_id).split(' ')[0]}: ` : (mine ? 'Du: ' : '')) : '';
    return html`<a class="msg-row ${t.key === open ? 'on' : ''} ${t.unread ? 'unread' : ''}" href="#/meddelanden/${t.key === 'all' ? 'alla' : t.key}" aria-current="${t.key === open ? 'page' : 'false'}">
      ${avatar(t.key, t.name)}
      <span class="mr-main"><span class="mr-top"><b class="mr-name">${t.key === 'all' ? 'Alla i teamet' : t.name}</b>${last ? html`<time class="mr-time">${dayShort(last.created_at)}</time>` : ''}</span>
        <span class="mr-prev">${last ? html`${who}${last.body.replace(/\s+/g, ' ').slice(0, 80)}` : html`<span class="muted">${t.key === 'all' ? (isAdmin ? 'Skriv till hela teamet' : 'Inga meddelanden till alla än') : 'Ingen konversation än'}</span>`}</span></span>
      ${t.unread ? html`<span class="mr-badge" aria-label="${t.unread} olästa">${t.unread > 99 ? '99+' : t.unread}</span>` : ''}</a>`;
  });

  const today = () => todayStockholm();
  function dayShort(iso) { const d = isoToStockholm(iso).date; return d === today() ? hhmm(iso) : d.slice(8) + '/' + d.slice(5, 7); }

  const bubbles = () => {
    if (!open) return '';
    const t = buildThreads(data.messages, people, me, data.cursors).find((x) => x.key === open);
    if (!t || !t.msgs.length) return html`<div class="msg-empty">${logoMark()}<p><b>${open === 'all' ? 'Inga meddelanden till alla än' : 'Säg hej till ' + t.name.split(' ')[0]}</b></p><p class="muted">${open === 'all' ? (isAdmin ? 'Det du skriver här ser alla i teamet.' : 'Här skriver administratörerna när något gäller alla.') : 'Det du skriver här ser bara ni två.'}</p></div>`;
    const seenByThem = open === 'all' ? 0 : theirCursor(data.cursors, open, me);
    const lastMine = open === 'all' ? null : [...t.msgs].reverse().find((m) => m.sender_id === me);
    return layoutThread(t.msgs, { me, seenUpto: seenAtOpen, today: today() }).map((it) => {
      if (it.type === 'day') return html`<div class="msg-day"><span>${it.label}</span></div>`;
      if (it.type === 'unread') return html`<div class="msg-new" id="msgnew"><span>Nya meddelanden</span></div>`;
      const { m, mine } = it; const mc = m.machine_id ? machineOf(m.machine_id) : null;
      const showName = open === 'all' && !mine && it.first;
      return html`<div class="cmsg ${mine ? 'mine' : 'theirs'} ${it.first ? 'first' : ''} ${it.last ? 'last' : ''}" data-id="${m.id}">
        ${open === 'all' && !mine ? (it.last ? avatar(m.sender_id, nameOf(m.sender_id), 'sm') : html`<span class="av sm ghost"></span>`) : ''}
        <div class="cbub-col">${showName ? html`<div class="msg-from">${nameOf(m.sender_id)}</div>` : ''}
          <div class="cbub">${mc ? html`<a class="msg-chip" href="#/m/${encodeURIComponent(mc.number)}">${icon('machine', 14)} ${mc.number}</a>` : ''}<span class="bt">${raw(body(m.body))}</span></div>
          ${it.last ? html`<div class="msg-meta"><time>${hhmm(m.created_at)}</time>${lastMine && m.id === lastMine.id ? html` · <span class="${seenByThem >= m.id ? 'seen' : ''}">${seenByThem >= m.id ? 'Läst' : 'Skickat'}</span>` : ''}</div>` : ''}</div></div>`;
    });
  };

  const canWrite = open && (open !== 'all' || isAdmin);
  const head = () => {
    const name = open === 'all' ? 'Alla i teamet' : nameOf(open); const p = people.find((x) => x.id === open);
    const sub = open === 'all' ? `${Math.max(people.length, 1)} personer · meddelanden från administratörer` : (p && p.role === 'admin' ? 'Administratör' : 'Mekaniker');
    return html`<header class="msg-head"><a class="icon-btn msg-back" href="#/meddelanden" aria-label="Alla konversationer">${icon('back', 22)}</a>${avatar(open, name)}<div class="grow"><b>${name}</b><div class="muted small">${sub}</div></div></header>`;
  };

  const main = !open
    ? html`<div class="msg-empty big">${logoMark(64)}<h2>Meddelanden</h2><p class="muted">Välj en konversation till vänster, eller skriv till alla i teamet.</p></div>`
    : html`${head()}<div class="msg-scroll" id="scroll" tabindex="0" aria-live="polite" aria-label="Meddelanden">${bubbles()}</div>
      ${canWrite ? html`<form class="msg-compose" id="cf" autocomplete="off">
          <div class="msg-pending hidden" id="pend"></div>
          <div class="msg-attach hidden" id="attachbox"><select name="machine" aria-label="Maskin"><option value="">Ingen maskin</option>${machines.map((m) => html`<option value="${m.id}" ${m.id === attached ? 'selected' : ''}>${m.number}${m.name ? ' - ' + m.name : ''}</option>`)}</select></div>
          <div class="msg-inrow"><button type="button" class="icon-btn" data-act="attach" aria-label="Gäller en maskin" title="Gäller en maskin">${icon('machine', 22)}</button>
            <textarea name="body" rows="1" maxlength="2000" placeholder="${open === 'all' ? 'Skriv till alla…' : 'Skriv ett meddelande…'}" aria-label="Meddelande" enterkeyhint="send"></textarea>
            <button class="msg-send" type="submit" aria-label="Skicka" title="Skicka (Enter)">${icon('send', 20)}</button></div>
          <div class="muted small msg-count hidden" id="cnt"></div></form>`
        : html`<div class="msg-ro muted">Bara administratörer kan skriva till alla.</div>`}`;

  return {
    title: 'Meddelanden',
    html: html`<div class="msgs" data-view="${open ? 'thread' : 'list'}">
      <aside class="msg-side" aria-label="Konversationer"><div class="msg-side-h"><h1>Meddelanden</h1></div><nav class="msg-rows" id="rows">${rows()}</nav></aside>
      <section class="msg-main" id="main" aria-label="Konversation">${main}</section></div>`,
    mount(root) {
      const scroll = $('#scroll', root); const form = $('#cf', root);
      const ta = form && form.elements.body;
      const nearBottom = () => !scroll || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
      const toBottom = (smooth = false) => { if (scroll) scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' }); };
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      // on opening: to the first new message, else the bottom
      const nm = $('#msgnew', root);
      if (nm && scroll) scroll.scrollTop = Math.max(0, nm.offsetTop - 60); else toBottom();

      let marking = false;
      async function markRead() {
        if (!open || marking || document.visibilityState !== 'visible') return;
        const t = buildThreads(data.messages, people, me, data.cursors).find((x) => x.key === open);
        const top = t && t.last ? t.last.id : 0;
        if (!top || top <= myCursor(data.cursors, open, me)) return;
        marking = true;
        try {
          await api.messages.markRead(open, top);
          const c = data.cursors.find((x) => x.user_id === me && x.thread === open); if (c) c.read_upto = top; else data.cursors.push({ user_id: me, thread: open, read_upto: top });
          window.dispatchEvent(new Event('mp:messages-changed'));
          $('#rows', root).innerHTML = asHtml(rows());
        } catch { /* it is tried again on the next round */ } finally { marking = false; }
      }
      markRead();

      const draw = ({ force = false } = {}) => {
        const stick = force || nearBottom();
        $('#rows', root).innerHTML = asHtml(rows());
        if (scroll) { scroll.innerHTML = asHtml(bubbles()); if (stick) toBottom(!force); }
      };
      let sig = `${data.messages.length ? data.messages[data.messages.length - 1].id : 0}:${JSON.stringify(data.cursors)}`;
      async function poll() {
        if (document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return;
        try {
          const next = await api.messages.list();
          const s = `${next.messages.length ? next.messages[next.messages.length - 1].id : 0}:${JSON.stringify(next.cursors)}`;
          if (s === sig) return;
          sig = s; data = next; draw(); markRead(); window.dispatchEvent(new Event('mp:messages-changed'));
        } catch { /* offline or logged out: the next round tries again */ }
      }
      const timer = setInterval(poll, POLL_MS);
      const onVis = () => { if (document.visibilityState === 'visible') poll(); };
      document.addEventListener('visibilitychange', onVis);

      if (form) {
        const pend = $('#pend', form); const box = $('#attachbox', form); const sel = form.elements.machine; const cnt = $('#cnt', form);
        const syncAttach = () => {
          attached = sel.value; const mm = attached ? machineOf(attached) : null;
          pend.classList.toggle('hidden', !mm); pend.innerHTML = mm ? asHtml(html`<span class="msg-chip">${icon('machine', 14)} ${mm.number}</span><button type="button" class="icon-btn" data-act="detach" aria-label="Ta bort maskinen">${icon('close', 16)}</button>`) : '';
          if (mm) box.classList.add('hidden');
        };
        sel.addEventListener('change', syncAttach); syncAttach();
        const fit = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; const n = ta.value.length; cnt.classList.toggle('hidden', n < 1700); cnt.textContent = `${n}/2000`; };
        ta.addEventListener('input', fit);
        const fine = matchMedia('(pointer: fine)').matches;         // Enter sends with a keyboard; on a phone Enter is a new line (the arrow button sends)
        ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && fine) { e.preventDefault(); form.requestSubmit(); } });
        let sending = false;
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const text = ta.value.trim(); if (!text || sending) return;
          sending = true; const sendBtn = $('.msg-send', form); sendBtn.disabled = true;
          const ghost = document.createElement('div'); ghost.className = 'cmsg mine last pending'; ghost.innerHTML = `<div class="cbub-col"><div class="cbub"><span class="bt">${body(text)}</span></div><div class="msg-meta">Skickar…</div></div>`;
          if (scroll) { scroll.appendChild(ghost); toBottom(true); }
          try {
            await api.messages.send(open === 'all' ? null : open, text, attached || null);
            ta.value = ''; fit(); attached = ''; sel.value = ''; syncAttach();
            data = await api.messages.list(); sig = `${data.messages.length ? data.messages[data.messages.length - 1].id : 0}:${JSON.stringify(data.cursors)}`;
            draw({ force: true }); markRead();
          } catch (err) { ghost.remove(); toast(err.message || 'Meddelandet kunde inte skickas. Försök igen.', { error: true }); }
          finally { sending = false; sendBtn.disabled = false; if (fine) ta.focus(); }
        });
        delegate(root, {
          attach: () => { box.classList.toggle('hidden'); if (!box.classList.contains('hidden')) sel.focus(); },
          detach: () => { sel.value = ''; syncAttach(); ta.focus(); },
        });
        if (fine && !nm) ta.focus({ preventScroll: true });
      }
      return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
    },
  };
}
