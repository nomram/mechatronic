// The tables in a backup, in the order they can be loaded back (parents first). `core` tables must be readable: if one is not, the job fails
// instead of writing a copy that looks complete but is not. The others are skipped with a note when the backup role cannot read them yet.
// NOT included, on purpose: the secrets (llm_api_keys, manual_keys, document_keys), logins and counters (login_attempts, used_nonces),
// help_requests / call_duty (they live for minutes) and the Auth schema (passwords): after a restore, people are invited again.
export const BACKUP_TABLES = [
  { name: 'workshops', core: true }, { name: 'profiles', core: true }, { name: 'machine_models', core: true }, { name: 'model_documents', core: false },
  { name: 'machines', core: true }, { name: 'calendar_events', core: true }, { name: 'service_tasks', core: true }, { name: 'service_records', core: true },
  { name: 'inspection_templates', core: true }, { name: 'inspections', core: true }, { name: 'inspection_items', core: true }, { name: 'parts_requests', core: true },
  { name: 'products', core: true }, { name: 'product_kits', core: false }, { name: 'product_kit_items', core: false }, { name: 'product_images', core: false },
  { name: 'settings', core: true }, { name: 'subscriptions', core: false }, { name: 'machine_images', core: true }, { name: 'chats', core: false }, { name: 'chat_members', core: false }, { name: 'messages', core: false }, { name: 'message_images', core: false }, { name: 'message_reactions', core: false },
  { name: 'staff_phones', core: false }, { name: 'notify_prefs', core: false }, { name: 'booking_requests', core: false }, { name: 'audit_log', core: true },
];
export const TABLE_NAMES = BACKUP_TABLES.map((t) => t.name);
