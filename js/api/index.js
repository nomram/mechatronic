// Picks the backend: the real Supabase project when js/config.js is filled in, otherwise the local demo backend.
// Only the chosen one is downloaded (the demo backend with its seed data is ~110 KB that a signed-in production user never needs).
import { config } from '../config.js';

/** Emergency mode (js/pages/emergency.js): a decrypted backup kept for this tab only, opened read-only instead of Supabase. */
export const EMERGENCY_KEY = 'mp_emergency';
async function emergencyApi() {
  try {
    const raw = sessionStorage.getItem(EMERGENCY_KEY); if (!raw) return null;
    const { backup, as } = JSON.parse(raw);
    const [{ createLocalApi }, { backupToLocal }] = await Promise.all([import('./local.js'), import('../../modules/backup-to-local.js')]);
    return createLocalApi({ emergency: true, data: backupToLocal(backup), as, at: backup.created_at });
  } catch { sessionStorage.removeItem(EMERGENCY_KEY); return null; }
}

export async function createApi() {
  const e = await emergencyApi(); if (e) return e;
  if (config.supabaseUrl && config.supabaseAnonKey && window.supabase) {
    const [{ createSupabaseApi }, { withReadCache }] = await Promise.all([import('./supabase.js'), import('./cache.js')]);
    return withReadCache(createSupabaseApi(config));          // the demo backend is local and instant: no cache there
  }
  const { createLocalApi } = await import('./local.js');
  return createLocalApi();
}
