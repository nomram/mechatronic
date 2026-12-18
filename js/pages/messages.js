// Meddelanden: chat between staff, group chats, and announcements to everyone (administrators). Left: the conversations (Alla first, then people and groups,
// most recent on top, an unread count on each); right: the conversation as bubbles with day separators, the sender's name on every message, "Nya meddelanden"
// where the unread start, pictures (small, removed after about 3 months), emoji reactions, a machine chip when a message is about a machine, and "Läst"
// under your last message in a private chat once the other person has seen it. Narrow screens show one side at a time (the list is #/meddelanden,
// a conversation is #/meddelanden/<person | group | alla>).
// Administrators have a box "Visa alla chattar": it adds the chats they are NOT in, read only. That is a separate, audited database function
// (admin_all_chats) - the audit log records every such reading - and the text on the page says so.
// No realtime socket: while the page is open it asks for news every few seconds (not while the tab is hidden). All logic of what goes where is in
// modules/messages-view.js; the database rules (who may write, who may read) are in schema.sql, not here.
import { html, asHtml, raw, esc, delegate, $ } from '../util.js';
import { icon, toast, logoMark, openDialog, confirmDialog } from '../ui.js';
import { buildThreads, layoutThread, myCursor, theirCursor, initials, hueOf, groupReactions, REACTIONS, PICKER, emojiKey } from '../../modules/messages-view.js';
import { isoToStockholm, todayStockholm } from '../../modules/calendar-range.js';
import { prepareMessageImage } from '../image-tools.js';
import { openImageViewer } from '../image-viewer.js';

const POLL_MS = 7000;
const ALL_KEY = 'mp_msg_all';
const hhmm = (iso) => isoToStockholm(iso).time;
const body = (t) => esc(t).replace(/\n/g, '<br>');

export async function render(ctx) {
  const { api } = ctx; const me = ctx.user.id; const isAdmin = ctx.user.role === 'admin';
  let showAll = isAdmin && sessionStorage.getItem(ALL_KEY) === '1';           // the administrators' overview: a choice for this visit only
  const [people, machines, first] = await Promise.all([api.messages.people(), api.machines.list().catch(() => []), api.messages.list({ all: showAll })]);
  let data = first;
  const nameOf = (id) => (people.find((p) => p.id === id) || { name: 'Okänd' }).name;
  const whoName = (id) => (id === me ? 'Du' : nameOf(id));
  const machineOf = (id) => machines.find((m) => m.id === id);
  const threads = () => buildThreads(data.messages, people, me, data.cursors, { chats: data.chats, members: data.members });
  const part = ctx.parts[1] || '';
  const open = part === 'alla' ? 'all' : (part && part !== me && threads().some((t) => t.key === part) ? part : '');
  let attached = '';
  if (ctx.query && ctx.query.m) { const mm = machines.find((x) => x.number === String(ctx.query.m).toUpperCase()); if (mm) attached = mm.id; }
  const seenAtOpen = open && !(threads().find((t) => t.key === open) || {}).readOnly ? myCursor(data.cursors, open, me) : Infinity;       // the "new" divider stays where it was when you opened the chat
  const thumbs = new Map();                                            // message id -> small picture ('' = none to show)
  let popFor = null;                                                   // { id, emoji }: who reacted with this emoji
  let pickFor = null;                                                  // message id: the emoji bar for reacting
  let picture = null;                                                  // { photo, thumb } waiting to be sent

  const avatar = (t, cls = '') => t.kind === 'all'
    ? html`<span class="av all ${cls}" aria-hidden="true">${icon('people', 20)}</span>`
    : t.kind === 'group' ? html`<span class="av grp ${cls}" aria-hidden="true">${icon('people', 20)}</span>`
      : t.kind === 'foreign' ? html`<span class="av foreign ${cls}" aria-hidden="true">${icon('lock', 18)}</span>`
        : html`<span class="av ${cls}" style="--h:${hueOf(t.name)}" aria-hidden="true">${initials(t.name)}</span>`;
  const personAvatar = (id, cls = '') => html`<span class="av ${cls}" style="--h:${hueOf(nameOf(id))}" aria-hidden="true">${initials(nameOf(id))}</span>`;

  const href = (t) => `#/meddelanden/${t.key === 'all' ? 'alla' : t.key}`;
  const preview = (m) => (m.body ? m.body.replace(/\s+/g, ' ').slice(0, 80) : '📷 Bild');
  const rows = () => {
    let shownForeignHead = false;
    return threads().map((t) => {
      const last = t.last; const mine = last && last.sender_id === me;
      const multi = t.kind !== 'person';
      const who = last ? (multi ? `${mine ? 'Du' : nameOf(last.sender_id).split(' ')[0]}: ` : (mine ? 'Du: ' : '')) : '';
      const head = t.kind === 'foreign' && !shownForeignHead ? (shownForeignHead = true, html`<div class="msg-sep" role="separator">Andras chattar · skrivskyddat, läsningen loggas</div>`) : '';
      return html`${head}<a class="msg-row ${t.key === open ? 'on' : ''} ${t.unread ? 'unread' : ''}" href="${href(t)}" aria-current="${t.key === open ? 'page' : 'false'}">
      ${avatar(t)}
      <span class="mr-main"><span class="mr-top"><b class="mr-name">${t.key === 'all' ? 'Alla i teamet' : t.name}</b>${last ? html`<time class="mr-time">${dayShort(last.created_at)}</time>` : ''}</span>
        <span class="mr-prev">${last ? html`${who}${preview(last)}` : html`<span class="muted">${t.key === 'all' ? (isAdmin ? 'Skriv till hela teamet' : 'Inga meddelanden till alla än') : t.kind === 'group' ? 'Inga meddelanden än' : 'Ingen konversation än'}</span>`}</span></span>
      ${t.unread ? html`<span class="mr-badge" aria-label="${t.unread} olästa">${t.unread > 99 ? '99+' : t.unread}</span>` : ''}</a>`;
    });
  };

  const today = () => todayStockholm();
  function dayShort(iso) { const d = isoToStockholm(iso).date; return d === today() ? hhmm(iso) : d.slice(8) + '/' + d.slice(5, 7); }

  const imageBlock = (m) => {
    if (!m.image) return '';
    if (m.image_removed_at) return html`<div class="msg-img gone">${icon('photo', 18)}<span><b>Bilden är borttagen</b><br>Bilder sparas i cirka 3 månader.</span></div>`;
    if (m.foreign) return html`<button type="button" class="msg-img ask" data-act="fimg" data-id="${m.id}">${icon('photo', 18)}<span>Visa bilden<br><small>Det loggas att du öppnar den.</small></span></button>`;
    const th = thumbs.get(m.id);
    return th ? html`<button type="button" class="msg-img" data-act="img" data-id="${m.id}" aria-label="Öppna bilden"><img src="${th}" alt="Bild i meddelandet" loading="lazy"></button>`
      : html`<div class="msg-img loading" aria-label="Bilden laddas">${icon('photo', 22)}</div>`;
  };

  const reactionsBlock = (m, canReact) => {
    const rx = groupReactions(data.reactions || [], m.id, me);
    const pick = canReact && pickFor === m.id ? html`<div class="rx-pick" role="group" aria-label="Reagera med">${REACTIONS.map((e) => html`<button type="button" data-act="rx" data-id="${m.id}" data-e="${e}" aria-label="Reagera med ${e}">${e}</button>`)}</div>` : '';
    const chips = rx.length ? html`<div class="msg-rx">${rx.map((r) => {
      const names = r.who.map(whoName).join(', ');
      return html`<button type="button" class="rx ${r.mine ? 'mine' : ''}" data-act="chip" data-id="${m.id}" data-e="${r.emoji}" title="${names}" aria-label="${r.emoji} ${r.count}: ${names}">${r.emoji} <span>${r.count}</span></button>`;
    })}</div>` : '';
    const pop = popFor && popFor.id === m.id ? (() => {
      const r = rx.find((x) => emojiKey(x.emoji) === emojiKey(popFor.emoji));
      if (!r) return '';
      return html`<div class="rx-pop" role="dialog" aria-label="Reaktioner"><div><span class="rx-big">${r.emoji}</span> ${r.who.map(whoName).join(', ')}</div>${canReact ? html`<button type="button" class="btn sm" data-act="rx" data-id="${m.id}" data-e="${r.emoji}">${r.mine ? 'Ta bort min reaktion' : `Reagera med ${r.emoji}`}</button>` : ''}</div>`;
    })() : '';
    return html`${pick}${chips}${pop}`;
  };

  const thread = () => (open ? threads().find((x) => x.key === open) : null);
  const bubbles = () => {
    if (!open) return '';
    const t = thread();
    const readOnly = !t || !!t.readOnly;
    if (!t || !t.msgs.length) return html`<div class="msg-empty">${logoMark()}<p><b>${open === 'all' ? 'Inga meddelanden till alla än' : t && t.kind === 'group' ? 'Skriv det första meddelandet' : 'Säg hej till ' + (t ? t.name.split(' ')[0] : '')}</b></p><p class="muted">${open === 'all' ? (isAdmin ? 'Det du skriver här ser alla i teamet.' : 'Här skriver administratörerna när något gäller alla.') : t && t.kind === 'group' ? 'Det du skriver här ser bara medlemmarna i gruppen.' : 'Det du skriver här ser bara ni två.'}</p></div>`;
    const priv = t.kind === 'person';
    const seenByThem = priv ? theirCursor(data.cursors, open, me) : 0;
    const lastMine = priv ? [...t.msgs].reverse().find((m) => m.sender_id === me) : null;
    return layoutThread(t.msgs, { me, seenUpto: seenAtOpen, today: today() }).map((it) => {
      if (it.type === 'day') return html`<div class="msg-day"><span>${it.label}</span></div>`;
      if (it.type === 'unread') return html`<div class="msg-new" id="msgnew"><span>Nya meddelanden</span></div>`;
      const { m, mine } = it; const mc = m.machine_id ? machineOf(m.machine_id) : null;
      const canReact = !readOnly;
      return html`<div class="cmsg ${mine ? 'mine' : 'theirs'} ${it.first ? 'first' : ''} ${it.last ? 'last' : ''}" data-id="${m.id}">
        ${!priv && !mine ? (it.last ? personAvatar(m.sender_id, 'sm') : html`<span class="av sm ghost"></span>`) : ''}
        <div class="cbub-col"><div class="msg-from">${nameOf(m.sender_id)}</div>
          <div class="cbub">${mc ? html`<a class="msg-chip" href="#/m/${encodeURIComponent(mc.number)}">${icon('machine', 14)} ${mc.number}</a>` : ''}${imageBlock(m)}${m.body ? html`<span class="bt">${raw(body(m.body))}</span>` : ''}</div>
          ${reactionsBlock(m, canReact)}
          ${it.last ? html`<div class="msg-meta"><time>${hhmm(m.created_at)}</time>${lastMine && m.id === lastMine.id ? html` · <span class="${seenByThem >= m.id ? 'seen' : ''}">${seenByThem >= m.id ? 'Läst' : 'Skickat'}</span>` : ''}</div>` : ''}</div>
        ${canReact ? html`<button type="button" class="rx-add" data-act="rxadd" data-id="${m.id}" aria-label="Reagera på meddelandet" title="Reagera">${icon('smile', 18)}</button>` : ''}</div>`;
    });
  };

  const canWrite = () => { const t = thread(); return !!t && !t.readOnly && (open !== 'all' || isAdmin); };
  const head = () => {
    const t = thread();
    const name = open === 'all' ? 'Alla i teamet' : t ? t.name : '';
    let sub;
    if (open === 'all') sub = `${Math.max(people.length, 1)} personer · meddelanden från administratörer`;
    else if (t.kind === 'group') sub = t.memberIds.map((id) => (id === me ? 'Du' : nameOf(id))).join(', ');
    else if (t.kind === 'foreign') sub = 'Du är inte med här · skrivskyddat, läsningen loggas';
    else { const p = people.find((x) => x.id === open); sub = p && p.role === 'admin' ? 'Administratör' : 'Mekaniker'; }
    return html`<header class="msg-head"><a class="icon-btn msg-back" href="#/meddelanden" aria-label="Alla konversationer">${icon('back', 22)}</a>${t ? avatar(t) : ''}<div class="grow"><b>${name}</b><div class="muted small msg-sub">${sub}</div></div></header>`;
  };

  const emojiPop = html`<div class="emoji-pop hidden" id="emo" role="group" aria-label="Emojis">${PICKER.map((e) => html`<button type="button" data-act="emo" data-e="${e}" aria-label="${e}">${e}</button>`)}</div>`;
  const main = !open
    ? html`<div class="msg-empty big">${logoMark(64)}<h2>Meddelanden</h2><p class="muted">Välj en konversation, skriv till alla i teamet eller starta en grupp.</p></div>`
    : html`${head()}<div class="msg-scroll" id="scroll" tabindex="0" aria-live="polite" aria-label="Meddelanden">${bubbles()}</div>
      ${canWrite() ? html`<form class="msg-compose" id="cf" autocomplete="off">
          ${emojiPop}
          <div class="msg-pending hidden" id="pend"></div>
          <div class="msg-pic hidden" id="picprev"></div>
          <div class="msg-attach hidden" id="attachbox"><select name="machine" aria-label="Maskin"><option value="">Ingen maskin</option>${machines.map((m) => html`<option value="${m.id}" ${m.id === attached ? 'selected' : ''}>${m.number}${m.name ? ' - ' + m.name : ''}</option>`)}</select></div>
          <div class="msg-inrow"><button type="button" class="icon-btn" data-act="attach" aria-label="Gäller en maskin" title="Gäller en maskin">${icon('machine', 22)}</button>
            <button type="button" class="icon-btn" data-act="pic" aria-label="Skicka en bild" title="Skicka en bild (sparas i cirka 3 månader)">${icon('photo', 22)}</button>
            <button type="button" class="icon-btn" data-act="emojis" aria-label="Emojis" title="Emojis" aria-expanded="false">${icon('smile', 22)}</button>
            <input type="file" id="picfile" accept="image/*" hidden>
            <textarea name="body" rows="1" maxlength="2000" placeholder="${open === 'all' ? 'Skriv till alla…' : 'Skriv ett meddelande…'}" aria-label="Meddelande" enterkeyhint="send"></textarea>
            <button class="msg-send" type="submit" aria-label="Skicka" title="Skicka (Enter)">${icon('send', 20)}</button></div>
          <div class="muted small msg-count hidden" id="cnt"></div>
          <div class="muted small msg-note">${icon('photo', 14)} Bilder tas bort efter cirka 3 månader. Administratörer kan läsa alla chattar (loggas). <a href="#/villkor">Villkor</a></div></form>`
        : html`<div class="msg-ro muted">${thread() && thread().readOnly ? 'Du läser andras chatt. Den är skrivskyddad och din läsning är sparad i granskningsloggen.' : 'Bara administratörer kan skriva till alla.'}</div>`}`;

  return {
    title: 'Meddelanden',
    html: html`<div class="msgs" data-view="${open ? 'thread' : 'list'}">
      <aside class="msg-side" aria-label="Konversationer"><div class="msg-side-h"><h1>Meddelanden</h1><button type="button" class="btn sm" data-act="newgroup">${icon('add', 16)} Ny grupp</button></div>
        ${isAdmin ? html`<div class="msg-allbox ${showAll ? 'on' : ''}"><label class="check"><input type="checkbox" id="allchats" ${showAll ? 'checked' : ''}> Visa alla chattar</label>
          <div class="muted small">${showAll ? 'Du ser även andras chattar, bara för läsning. Varje läsning sparas i granskningsloggen.' : 'Som standard ser du bara dina egna chattar. Alla chattar kan läsas, men det loggas.'}</div></div>` : ''}
        <nav class="msg-rows" id="rows">${rows()}</nav>
        <div class="msg-side-f muted small"><a href="#/villkor">Villkor och personuppgifter</a></div></aside>
      <section class="msg-main" id="main" aria-label="Konversation">${main}</section></div>`,
    mount(root) {
      const scroll = $('#scroll', root); const form = $('#cf', root);
      const ta = form && form.elements.body;
      const nearBottom = () => !scroll || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
      const toBottom = (smooth = false) => { if (scroll) scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' }); };
      // on opening: to the first new message, else the bottom
      const nm = $('#msgnew', root);
      if (nm && scroll) scroll.scrollTop = Math.max(0, nm.offsetTop - 60); else toBottom();

      const sigOf = (d) => `${d.messages.length ? d.messages[d.messages.length - 1].id : 0}:${d.messages.filter((m) => m.image_removed_at).length}:${JSON.stringify(d.cursors)}:${(d.reactions || []).length}:${(d.chats || []).length}`;
      let sig = sigOf(data);

      let marking = false;
      async function markRead() {
        const t = thread();
        if (!open || !t || t.readOnly || marking || document.visibilityState !== 'visible') return;
        const top = t.last ? t.last.id : 0;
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

      // the small pictures are fetched for the messages on screen (once each), not with the list
      let fetching = false;
      async function ensureThumbs() {
        const t = thread(); if (!t || fetching) return;
        const need = t.msgs.filter((m) => m.image && !m.image_removed_at && !m.foreign && !thumbs.has(m.id)).map((m) => m.id);
        if (!need.length) return;
        fetching = true;
        try {
          const got = await api.messages.thumbs(need);
          for (const id of need) { const g = got.find((x) => x.message_id === id); thumbs.set(id, g && g.thumb ? g.thumb : ''); if (g && g.removed_at) { const m = t.msgs.find((x) => x.id === id); if (m) m.image_removed_at = g.removed_at; } }
          draw();
        } catch { for (const id of need) thumbs.set(id, ''); } finally { fetching = false; }
      }

      const draw = ({ force = false } = {}) => {
        const stick = force || nearBottom();
        $('#rows', root).innerHTML = asHtml(rows());
        if (scroll) { const keep = scroll.scrollTop; scroll.innerHTML = asHtml(bubbles()); if (stick) toBottom(!force); else scroll.scrollTop = keep; }
        ensureThumbs();
      };
      ensureThumbs();

      async function poll() {
        if (document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return;
        try {
          const next = await api.messages.list({ all: showAll });
          const s = sigOf(next);
          if (s === sig) return;
          sig = s; data = next; draw(); markRead(); window.dispatchEvent(new Event('mp:messages-changed'));
        } catch { /* offline or logged out: the next round tries again */ }
      }
      const timer = setInterval(poll, POLL_MS);
      const onVis = () => { if (document.visibilityState === 'visible') poll(); };
      document.addEventListener('visibilitychange', onVis);

      async function react(id, emoji) {
        pickFor = null;
        try {
          const on = await api.messages.react(id, emoji);
          const k = emojiKey(emoji); const rs = data.reactions || (data.reactions = []);
          const i = rs.findIndex((r) => r.message_id === id && r.user_id === me && emojiKey(r.emoji) === k);
          if (on && i < 0) rs.push({ message_id: id, user_id: me, emoji: k }); else if (!on && i >= 0) rs.splice(i, 1);
          sig = sigOf(data);
        } catch (err) { toast(err.message || 'Reaktionen kunde inte sparas.', { error: true }); }
        draw();
      }

      // ---- the administrators' overview, a new group, pictures
      const all = $('#allchats', root);
      if (all) all.addEventListener('change', async () => {
        if (all.checked) {
          const yes = await confirmDialog({ title: 'Visa alla chattar?', text: 'Du kommer att kunna läsa andras privata chattar och gruppchattar, bara för läsning. Det sparas i granskningsloggen att du har läst dem (när, och hur många meddelanden, aldrig själva texten). Fortsätt?', ok: 'Visa alla chattar' });
          if (!yes) { all.checked = false; return; }
        }
        showAll = all.checked; try { sessionStorage.setItem(ALL_KEY, showAll ? '1' : '0'); } catch { /* it is then the default again after a reload */ }
        const t = thread();
        if (!showAll && t && t.readOnly) { ctx.go('#/meddelanden'); return; }
        ctx.refresh();
      });

      async function newGroup() {
        const others = people.filter((p) => p.id !== me);
        await openDialog({
          body: html`<div class="row"><h2 class="grow">Ny grupp</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
            <p class="muted">Välj minst två personer. Bara ni i gruppen kan läsa den (administratörer kan se alla chattar via en loggad översikt).</p>
            <form class="stack" id="gf"><label class="field"><span>Namn (valfritt)</span><input name="name" maxlength="40" autocomplete="off" placeholder="t.ex. Bygget"></label>
              <fieldset class="msg-pick"><legend>Medlemmar</legend>${others.map((p) => html`<label class="check"><input type="checkbox" name="m" value="${p.id}"> ${p.name}<span class="muted small"> · ${p.role === 'admin' ? 'Administratör' : 'Mekaniker'}</span></label>`)}</fieldset>
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Skapa grupp</button></div></form>`,
          onSubmit: async (f, c) => {
            const ids = [...f.querySelectorAll('input[name="m"]:checked')].map((x) => x.value);
            if (ids.length < 2) { toast('Välj minst två personer till gruppen.', { error: true }); return; }
            try { const id = await api.messages.createChat(f.elements.name.value, ids); c.close(); ctx.go(`#/meddelanden/${id}`); } catch (err) { toast(err.message || 'Gruppen kunde inte skapas.', { error: true }); }
          },
        });
      }

      function openPhoto(id, foreign) {
        const m = data.messages.find((x) => x.id === id);
        openImageViewer({ title: m ? `Bild från ${nameOf(m.sender_id)}` : 'Bild', items: [{ thumb: thumbs.get(id) || '', load: async () => {
          const r = foreign ? await api.messages.adminPhoto(id) : await api.messages.photo(id);
          if (!r || !r.photo) throw new Error('Bilden är borttagen.');
          return r.photo;
        } }] });
      }

      delegate(root, {
        newgroup: newGroup,
        img: (el) => openPhoto(Number(el.dataset.id), false),
        fimg: (el) => openPhoto(Number(el.dataset.id), true),
        rxadd: (el) => { const id = Number(el.dataset.id); pickFor = pickFor === id ? null : id; popFor = null; draw(); },
        rx: (el) => react(Number(el.dataset.id), el.dataset.e),
        chip: (el) => { const id = Number(el.dataset.id); popFor = popFor && popFor.id === id && popFor.emoji === el.dataset.e ? null : { id, emoji: el.dataset.e }; pickFor = null; draw(); },
      });
      root.addEventListener('click', (e) => {
        if (!popFor && pickFor === null) return;
        if (e.target.closest('.rx-pop, .rx-pick, [data-act="chip"], [data-act="rxadd"], [data-act="rx"]')) return;
        popFor = null; pickFor = null; draw();
      });

      if (form) {
        const pend = $('#pend', form); const box = $('#attachbox', form); const sel = form.elements.machine; const cnt = $('#cnt', form);
        const prev = $('#picprev', form); const file = $('#picfile', form); const emo = $('#emo', form);
        const syncAttach = () => {
          attached = sel.value; const mm = attached ? machineOf(attached) : null;
          pend.classList.toggle('hidden', !mm); pend.innerHTML = mm ? asHtml(html`<span class="msg-chip">${icon('machine', 14)} ${mm.number}</span><button type="button" class="icon-btn" data-act="detach" aria-label="Ta bort maskinen">${icon('close', 16)}</button>`) : '';
          if (mm) box.classList.add('hidden');
        };
        const syncPic = () => {
          prev.classList.toggle('hidden', !picture);
          prev.innerHTML = picture ? asHtml(html`<img src="${picture.thumb}" alt="Bilden som skickas"><span class="muted small">Bilden skickas med meddelandet och tas bort efter cirka 3 månader.</span><button type="button" class="icon-btn" data-act="nopic" aria-label="Ta bort bilden">${icon('close', 16)}</button>`) : '';
        };
        sel.addEventListener('change', syncAttach); syncAttach();
        const fit = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; const n = ta.value.length; cnt.classList.toggle('hidden', n < 1700); cnt.textContent = `${n}/2000`; };
        ta.addEventListener('input', fit);
        const fine = matchMedia('(pointer: fine)').matches;         // Enter sends with a keyboard; on a phone Enter is a new line (the arrow button sends)
        ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && fine) { e.preventDefault(); form.requestSubmit(); } });
        file.addEventListener('change', async () => {
          const f = file.files && file.files[0]; file.value = ''; if (!f) return;
          try { picture = await prepareMessageImage(f); syncPic(); } catch (err) { toast(err.message || 'Bilden kunde inte användas.', { error: true }); }
        });
        let sending = false;
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const text = ta.value.trim(); if ((!text && !picture) || sending) return;
          sending = true; const sendBtn = $('.msg-send', form); sendBtn.disabled = true;
          const ghost = document.createElement('div'); ghost.className = 'cmsg mine last pending'; ghost.innerHTML = `<div class="cbub-col"><div class="cbub">${picture ? `<img class="msg-ghost-img" src="${esc(picture.thumb)}" alt="">` : ''}<span class="bt">${body(text)}</span></div><div class="msg-meta">Skickar…</div></div>`;
          if (scroll) { scroll.appendChild(ghost); toBottom(true); }
          const t = thread();
          try {
            await api.messages.send(t.kind === 'person' ? open : null, text, attached || null, { chat: t.kind === 'group' ? open : null, photo: picture && picture.photo, thumb: picture && picture.thumb });
            ta.value = ''; fit(); attached = ''; sel.value = ''; syncAttach(); picture = null; syncPic(); emo.classList.add('hidden');
            data = await api.messages.list({ all: showAll }); sig = sigOf(data);
            draw({ force: true }); markRead();
          } catch (err) { ghost.remove(); toast(err.message || 'Meddelandet kunde inte skickas. Försök igen.', { error: true }); }
          finally { sending = false; sendBtn.disabled = false; if (fine) ta.focus(); }
        });
        delegate(form, {
          attach: () => { box.classList.toggle('hidden'); if (!box.classList.contains('hidden')) sel.focus(); },
          detach: () => { sel.value = ''; syncAttach(); ta.focus(); },
          pic: () => file.click(),
          nopic: () => { picture = null; syncPic(); },
          emojis: (el) => { const on = emo.classList.toggle('hidden') === false; el.setAttribute('aria-expanded', String(on)); },
          emo: (el) => {
            const s = ta.selectionStart ?? ta.value.length, en = ta.selectionEnd ?? s; const e = el.dataset.e;
            ta.value = ta.value.slice(0, s) + e + ta.value.slice(en); ta.setSelectionRange(s + e.length, s + e.length); fit(); ta.focus();
          },
        });
        if (fine && !nm) ta.focus({ preventScroll: true });
      }
      return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
    },
  };
}
