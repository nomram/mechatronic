// Picks the backend: the real Supabase project when js/config.js is filled in, otherwise the local demo backend.
import { config } from '../config.js';
import { createLocalApi } from './local.js';
import { createSupabaseApi } from './supabase.js';
import { withReadCache } from './cache.js';
import { backupToLocal } from '../../modules/backup-to-local.js';

/** Emergency mode (js/pages/emergency.js): a decrypted backup kept for this tab only, opened read-only instead of Supabase. */
export const EMERGENCY_KEY = 'mp_emergency';
function emergencyApi() {
  try {
    const raw = sessionStorage.getItem(EMERGENCY_KEY); if (!raw) return null;
    const { backup, as } = JSON.parse(raw);
    return createLocalApi({ emergency: true, data: backupToLocal(backup), as, at: backup.created_at });
  } catch { sessionStorage.removeItem(EMERGENCY_KEY); return null; }
}

export function createApi() {
  const e = emergencyApi(); if (e) return e;
  if (config.supabaseUrl && config.supabaseAnonKey && window.supabase) return withReadCache(createSupabaseApi(config));          // the demo backend is local and instant: no cache there
  return createLocalApi();
}
