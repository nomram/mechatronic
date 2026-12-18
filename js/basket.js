// The basket lives in this browser only (one per signed-in person), until it is sent to the warehouse or emptied.
import { normalize } from '../modules/basket.js';

const key = (userId) => `mp_basket_${String(userId || 'x').slice(0, 40)}`;
export const loadBasket = (userId) => { try { return normalize(JSON.parse(localStorage.getItem(key(userId)) || '[]')); } catch { return []; } };
export function saveBasket(userId, list) {
  try { localStorage.setItem(key(userId), JSON.stringify(normalize(list))); } catch { /* the basket then lasts until the page is closed */ }
  window.dispatchEvent(new Event('mp:basket'));
}
