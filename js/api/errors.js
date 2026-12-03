// One error type for the whole data layer, so pages can react to a CODE instead of parsing messages.
// codes: invalid | slider | locked | blocked | inactive | forbidden | locked_edit | notfound | conflict | network | unknown
export class ApiError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Turn a Postgres / PostgREST error from Supabase into something a person can read (Swedish). */
export function fromSupabase(error) {
  if (!error) return null;
  const msg = String(error.message || error);
  if (/locked|set like concrete|24 hours/i.test(msg)) return new ApiError('locked_edit', 'Den här posten är låst: den kunde bara ändras under 24 timmar efter att den skapades.');
  if (/admin only|permission denied|row-level security|not allowed|42501/i.test(msg + (error.code || ''))) return new ApiError('forbidden', 'Du har inte behörighet till det här.');
  if (/duplicate key|unique/i.test(msg)) return new ApiError('conflict', 'Det finns redan en post med de uppgifterna.');
  if (/last active admin|your own role/i.test(msg)) return new ApiError('forbidden', 'Den ändringen är inte tillåten (sista administratören eller egen roll).');
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return new ApiError('network', 'Det går inte att nå servern just nu.');
  return new ApiError('unknown', 'Något gick fel. Försök igen.');
}
