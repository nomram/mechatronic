// Connection settings. Leave supabaseUrl EMPTY to run in demo mode (everything stored in this browser, clearly labelled).
// When the Supabase project exists, fill in the two public values below (Project settings > API). The anon key is meant to be
// public - what it may do is decided by the database's row level security, not by hiding the key. NEVER put the
// service_role key here or anywhere in this repository.
export const config = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  // Shown on the login screen and used as the public contact fallback; the real contact lives in the database (Admin > Inställningar).
  appName: 'Maskinpark',
};
