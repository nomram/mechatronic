// Turns a decrypted backup (rows exactly as the database held them) into the data shape of the app's local backend (js/api/local.js), so the app
// can be opened read-only from a backup file when Supabase is not answering ("nödläge"). Pure: no storage, no network.
const arr = (x) => (Array.isArray(x) ? x : []);

export function backupToLocal(b) {
  const t = (b && b.tables) || {};
  const settings = {};
  for (const r of arr(t.settings)) if (r && r.key != null) settings[r.key] = r.value;
  const users = arr(t.profiles).map((p) => ({ id: p.id, email: p.email || '', display_name: p.display_name || '', role: p.role, active: p.active !== false, created_at: p.created_at || null, password: null }));
  return {
    v: 2, manualKeys: {}, cursors: [], attempts: [], help_requests: [], call_duty: {},
    users, workshops: arr(t.workshops), models: arr(t.machine_models).map((m) => ({ ...m, manual_path: null })), machines: arr(t.machines),
    events: arr(t.calendar_events), tasks: arr(t.service_tasks), records: arr(t.service_records), templates: arr(t.inspection_templates),
    inspections: arr(t.inspections), items: arr(t.inspection_items), parts: arr(t.parts_requests), images: arr(t.machine_images), products: arr(t.products),
    subs: arr(t.subscriptions), audit: arr(t.audit_log), messages: arr(t.messages), documents: arr(t.model_documents),
    settings: { order_email: '', order_company: '', ...settings },
  };
}

/** the people who may be picked in emergency mode: active staff */
export const staffOf = (data) => data.users.filter((u) => u.active && ['mechanic', 'admin'].includes(u.role));
