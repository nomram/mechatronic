// Saving a machine's details. Only what the person actually changed is sent, so a colleague's newer text in another field is left alone.
const norm = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim();

export const changedFields = (before, after) => Object.keys(after).filter((k) => norm(after[k]) !== norm(before[k]));

/** of the changed fields, the ones somebody else has changed (to something else) since the page was opened */
export const clashing = (before, now, after) => changedFields(before, after).filter((k) => norm(now[k]) !== norm(before[k]) && norm(now[k]) !== norm(after[k]));

/** other active machines that already carry this serial number */
export const sameSerial = (machines, serial, selfId = null) => {
  const s = norm(serial).toLowerCase();
  return s ? machines.filter((m) => m.id !== selfId && !m.archived_at && norm(m.serial).toLowerCase() === s) : [];
};
