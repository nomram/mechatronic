// Connection settings. Leave supabaseUrl EMPTY to run in demo mode (everything stored in this browser, clearly labelled).
// When the Supabase project exists, fill in the two public values below (Project settings > API). The anon key is meant to be
// public - what it may do is decided by the database's row level security, not by hiding the key. NEVER put the
// service_role key here or anywhere in this repository.
//
// On GitHub Pages these values are written at build time from repository VARIABLES (SUPABASE_URL, SUPABASE_ANON_KEY, LLM_CONFIG), so
// this file can stay as it is. See scripts/build-site.mjs.
export const config = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  appName: 'Maskinpark',
  // The offline assistant model (WebLLM, runs in the browser on WebGPU). Empty = not set up: the assistant then uses Groq / manual search.
  // Produced by ml/build.sh + ml/upload.py; see ml/README.md.
  llm: { modelId: '', modelUrls: [], modelLib: '', integrity: {}, sizeGB: 0, contextWindow: 4096 },
  // Where "Publicera till GitHub" (Admin > Modeller > Ladda upp manual) commits the encrypted manuals. Filled in by the Pages build.
  github: { owner: '', repo: '', branch: 'main' },
};
