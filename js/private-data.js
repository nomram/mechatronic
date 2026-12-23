// What this browser keeps about a person besides the session: their own Groq key, the assistant conversation, half-written notes and the
// parts basket. On a shared tablet the next person to sign in must not find (or be able to use) any of it, so signing out removes it.
// Theme, text size, the guide and "what is new" are about the device, not the person, and stay.
const PRIVATE = ['mp_groq_key', 'mp_chat_v2', 'mp_drafts', 'mp_basket_', 'mp_ai_usage', 'mp_msg_all', 'mp_last_machine'];

export function wipePrivateData(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  if (!storage) return 0;
  let n = 0;
  try {
    for (const k of Object.keys(storage)) if (PRIVATE.some((p) => k === p || k.startsWith(p))) { storage.removeItem(k); n++; }
  } catch { /* storage blocked: nothing was kept either */ }
  return n;
}

// A login that simply runs out leaves those things where they are, so that the same person finds their half-written notes again. When someone ELSE
// signs in on the device, they go first.
const WHOSE = 'mp_whose';
export function claimDevice(userId, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  if (!userId || !storage) return false;
  try {
    const before = storage.getItem(WHOSE);
    if (before === userId) return false;
    storage.setItem(WHOSE, userId);
    if (!before) return false;
    wipePrivateData(storage);
    return true;
  } catch { return false; }
}
