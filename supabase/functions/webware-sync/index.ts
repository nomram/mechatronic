// webware-sync - copies the warehouse app's items, photos and kits into Maskinpark's catalogue. Administrators only.
//
//   POST { check: true }   ->   { ok, items, kits, images }       (signs in and counts; changes nothing)
//   POST {}                ->   { inserted, updated, skipped, kits, images }
//
// The warehouse app is a SEPARATE Supabase project with its own users. This function signs in to it with a dedicated, read-only account
// whose e-mail and password are function secrets (WEBWARE_EMAIL, WEBWARE_PASSWORD) that only a Supabase administrator can set - they never
// reach the browser. Everything it reads is written through public.import_webware(), which keeps one audit entry per batch. It only READS
// from the warehouse app; nothing is ever written back. (WEBWARE_URL / WEBWARE_ANON_KEY are public values and can be overridden.)

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { countryFrom, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED } from '../_shared/geo.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const WW_URL = (env('WEBWARE_URL') || 'https://qagdbkvcgxurnqowlokx.supabase.co').replace(/\/$/, '');
const WW_ANON = env('WEBWARE_ANON_KEY') || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhZ2Ria3ZjZ3h1cm5xb3dsb2t4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc4MTY0MDEsImV4cCI6MjEwMzM5MjQwMX0.tteGQHJTQ775oB0IllbS0oOIPlshngD9yqy_elVl5NU';
const PAGE = 1000;

async function wwLogin(): Promise<string> {
  const email = env('WEBWARE_EMAIL'); const password = env('WEBWARE_PASSWORD');
  if (!email || !password) throw new Error('WEBWARE_EMAIL och WEBWARE_PASSWORD är inte inställda som hemligheter på funktionen.');
  const res = await fetch(`${WW_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: WW_ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error('Lagerappen godkände inte inloggningen (kontrollera e-post och lösenord).');
  return j.access_token as string;
}
async function wwRows(token: string, table: string, select: string, order: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const res = await fetch(`${WW_URL}/rest/v1/${table}?select=${encodeURIComponent(select)}&order=${order}`, {
      headers: { apikey: WW_ANON, Authorization: `Bearer ${token}`, Range: `${from}-${from + PAGE - 1}`, 'Range-Unit': 'items' }, signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`Lagerappen svarade ${res.status} på ${table}.`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (okOrigins.length && !okOrigins.includes(req.headers.get('origin') ?? '')) return json(403, { error: 'origin not allowed' }, cors);

  // only a signed-in, active administrator
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who } = token ? await asUser.auth.getUser(token) : { data: null };
  const { data: me } = who?.user ? await service.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle() : { data: null };
  if (!me || !me.active || me.role !== 'admin') return json(403, { error: 'Bara administratörer kan hämta artiklar från lagerappen.' }, cors);
  const { data: cs } = await service.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const allowed = normalizeCountries(cs?.value).length ? normalizeCountries(cs?.value) : (cs?.value?.length === 0 ? [] : DEFAULT_ALLOWED);
  if (!isCountryAllowed(countryFrom(req.headers), allowed, { onUnknown: 'deny' })) return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);

  let body: { check?: unknown } = {};
  try { body = await req.json(); } catch { /* an empty body is fine */ }
  try {
    const t = await wwLogin();
    const items = await wwRows(t, 'items', 'btk,manufacturer,itemnumber,itemname_en,itemname_sv,itemnumber2,itemnumber3,numberofitems,inventorylocation,location_code,comments,link,image_full_url,image_thumb_url', 'btk.asc');
    const images = await wwRows(t, 'item_images', 'btk,full_url,thumb_url,is_main,sort_order', 'id.asc').catch(() => []);
    const kitRows = await wwRows(t, 'kits', 'id,kitnumber,name', 'id.asc').catch(() => []);
    const kitItems = await wwRows(t, 'kit_items', 'kit_id,btk,quantity', 'kit_id.asc').catch(() => []);
    if (body.check === true) return json(200, { ok: true, items: items.length, kits: kitRows.length, images: images.length }, cors);

    const total = { inserted: 0, updated: 0, skipped: 0, kits: 0, images: 0 };
    const imgByBtk = new Map<string, Record<string, unknown>[]>();
    for (const i of images) { const k = String(i.btk); if (!imgByBtk.has(k)) imgByBtk.set(k, []); imgByBtk.get(k)!.push(i); }
    const add = (r: Record<string, number> | null) => { if (r) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += Number(r[k] ?? 0); };
    for (let i = 0; i < items.length; i += 1000) {
      const chunk = items.slice(i, i + 1000);
      const imgs = chunk.flatMap((x) => imgByBtk.get(String(x.btk)) ?? []);
      const { data, error } = await service.rpc('import_webware', { p_items: chunk, p_kits: [], p_images: imgs });
      if (error) throw new Error('Det gick inte att spara artiklarna: ' + error.message.slice(0, 160));
      add(data);
    }
    const byKit = new Map<string, { btk: string; quantity: number }[]>();
    for (const k of kitItems) { const id = String(k.kit_id); if (!byKit.has(id)) byKit.set(id, []); byKit.get(id)!.push({ btk: String(k.btk), quantity: Number(k.quantity) || 1 }); }
    const kits = kitRows.map((k) => ({ id: String(k.id), kitnumber: k.kitnumber ?? '', name: k.name, items: byKit.get(String(k.id)) ?? [] }));
    for (let i = 0; i < kits.length; i += 300) {
      const { data, error } = await service.rpc('import_webware', { p_items: [], p_kits: kits.slice(i, i + 300), p_images: [] });
      if (error) throw new Error('Det gick inte att spara paketen: ' + error.message.slice(0, 160));
      add(data);
    }
    return json(200, total, cors);
  } catch (e) {
    return json(502, { error: e instanceof Error ? e.message : 'Det gick inte att hämta från lagerappen.', code: 'upstream' }, cors);
  }
});
