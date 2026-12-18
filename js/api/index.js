// Picks the backend: the real Supabase project when js/config.js is filled in, otherwise the local demo backend.
import { config } from '../config.js';
import { createLocalApi } from './local.js';
import { createSupabaseApi } from './supabase.js';
import { withReadCache } from './cache.js';

export function createApi() {
  if (config.supabaseUrl && config.supabaseAnonKey && window.supabase) return withReadCache(createSupabaseApi(config));          // the demo backend is local and instant: no cache there
  return createLocalApi();
}
