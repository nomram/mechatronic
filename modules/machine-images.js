// Pictures of a machine: 1-5, one of them "main", in a chosen order. The same rules the database enforces (add_machine_image,
// set_main_machine_image, reorder_machine_images, remove_machine_image in schema.sql); this copy serves the demo mode and the screen.
//
// A picture is { id, position (1-based), is_main, thumb, photo? }. Functions here return NEW lists and never change their input.

export const MAX_IMAGES = 5;
export const MAX_SIDE = 1280;           // the picture
export const MAX_THUMB_SIDE = 480;      // the small copy for lists and the public page
export const MAX_PHOTO_CHARS = 450000;  // same limits as the database's check constraints
export const MAX_THUMB_CHARS = 70000;

const renumber = (list) => list.map((p, i) => ({ ...p, position: i + 1 }));
export const sorted = (list) => [...list].sort((a, b) => a.position - b.position);

export function addImage(list, img) {
  if (list.length >= MAX_IMAGES) throw new Error(`En maskin kan ha högst ${MAX_IMAGES} bilder.`);
  return renumber([...sorted(list).map((p) => ({ ...p })), { ...img, is_main: list.length === 0 }]);
}

export function setMain(list, id) {
  if (!list.some((p) => p.id === id)) throw new Error('Bilden finns inte.');
  return sorted(list).map((p) => ({ ...p, is_main: p.id === id }));
}

/** ids = EVERY picture id, in the wanted order */
export function reorder(list, ids) {
  const have = new Set(list.map((p) => p.id));
  if (ids.length !== have.size || new Set(ids).size !== ids.length || ids.some((i) => !have.has(i))) throw new Error('Listan måste innehålla varje bild en gång.');
  const byId = new Map(list.map((p) => [p.id, p]));
  return renumber(ids.map((i) => ({ ...byId.get(i) })));
}

/** the id order after moving one picture a step: dir -1 = earlier, +1 = later; at the ends nothing changes */
export function moved(list, id, dir) {
  const ids = sorted(list).map((p) => p.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return ids;
}

export function removeImage(list, id) {
  const rest = sorted(list).filter((p) => p.id !== id);
  if (rest.length === list.length) throw new Error('Bilden finns inte.');
  const out = renumber(rest);
  if (out.length && !out.some((p) => p.is_main)) out[0] = { ...out[0], is_main: true };
  return out;
}

/** size to scale a picture down to so its longest side is at most `max` (never scales up) */
export function fitSize(width, height, max) {
  const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

export const isJpegDataUrl = (s) => typeof s === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s);
