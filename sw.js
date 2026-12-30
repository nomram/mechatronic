// Service worker: lets the app open instantly and keep working for what was already loaded when the signal is bad (a workshop
// basement, a field visit). Strategy - NETWORK FIRST: online, you always get the newest files (so an update is never hidden
// behind a stale cache); offline, the last good copy is served. Only this app's own files and its four pinned CDN libraries are
// cached - never the database / Edge Function traffic (different origin, and it must always be live and permissioned).
// Bump VERSION when this list changes; scripts/tests/sw.test.mjs fails if a file is missing from it.
const VERSION = 'mp-v102';
const SHELL = [
  './', 'index.html', 'reset.html', 'manifest.webmanifest', 'css/app.css',
  'js/main.js', 'js/config.js', 'js/util.js', 'js/ui.js', 'js/theme.js', 'js/theme-toggle.js', 'js/tour.js', 'js/call.js', 'js/call-watch.js', 'js/help-call.js', 'modules/call-link.js', 'js/auth-landing.js', 'js/nav-history.js', 'js/prefetch.js', 'js/osm-map.js', 'modules/geo.js', 'js/logger.js', 'js/slider.js', 'js/reset.js', 'js/frame-guard.js', 'js/splash.js',
  'js/api/index.js', 'js/api/errors.js', 'js/api/local.js', 'js/api/local-customer.js', 'js/api/supabase.js', 'modules/customer-state.js', 'js/pages/customer.js', 'js/pages/requests.js',
  'js/pages/login.js', 'js/pages/emergency.js', 'modules/backup-format.js', 'modules/backup-to-local.js', 'js/pages/public.js', 'js/pages/dashboard.js', 'js/pages/machine.js', 'js/pages/calendar.js', 'js/pages/event-dialog.js',
  'js/pages/catalog.js', 'js/pages/admin.js', 'js/pages/logs.js', 'js/pages/scan.js', 'js/pages/assistant.js', 'js/pages/messages.js', 'js/pages/terms.js', 'modules/messages-view.js', 'js/pages/manual.js', 'js/pdfview.js', 'js/image-tools.js', 'js/machine-gallery.js', 'js/pages/notes.js', 'js/annotate.js', 'js/annot-store.js', 'modules/annotations.js',
  'modules/sanitize.js', 'modules/holidays-se.js', 'modules/machine-number.js', 'modules/machine-images.js', 'modules/contact-links.js', 'modules/availability.js',
  'modules/checklist.js', 'modules/view-as.js', 'modules/audit-view.js', 'modules/hash-chain.js', 'modules/calendar-range.js', 'modules/search.js', 'modules/seed-service.js',
  'modules/service-due.js', 'modules/product-import.js', 'modules/csv.js', 'modules/assistant.js', 'modules/assistant-plan.js', 'modules/assistant-tools.js', 'modules/calc.js', 'modules/assistant-check.js', 'modules/assistant-guide.js', 'modules/dictation.js', 'js/assistant-lookups.js', 'supabase/functions/_shared/assistant-agent.js', 'modules/equipment.js', 'modules/machine-edit.js', 'js/equipment-ui.js', 'js/card-view.js', 'js/drill-fields.js', 'js/fleet-export.js', 'modules/fleet-search.js', 'modules/drill-units.js', 'modules/card-draft.js', 'js/whats-new.js', 'js/private-data.js', 'modules/manual-relations.js', 'modules/changelog.js', 'modules/assistant-actions.js', 'modules/basket.js', 'modules/event-history.js',
  'modules/booking-defaults.js', 'js/api/cache.js', 'js/image-viewer.js', 'js/model-strip.js', 'modules/model-photos.js', 'js/spec-card.js', 'js/looks.js', 'modules/looks-core.js', 'modules/spec-list.js', 'js/model3d.js', 'js/viewer3d.js', 'modules/booking-extras.js', 'modules/seed-equipment.js', 'modules/assistant-memory.js', 'modules/manual-crypto.js', 'modules/block-store.js', 'modules/demo-manual.js', 'modules/rag.js', 'modules/llm-tools.js', 'modules/manual-build.js', 'js/local-llm.js', 'js/llm-worker.js', 'js/github-publish.js', 'js/manual-upload.js', 'js/manual-drafts.js', 'js/ocr.js', 'js/assistant-client.js', 'js/assistant-run.js', 'js/basket.js', 'js/rag-store.js', 'js/range-picker.js', 'modules/range-pick.js', 'modules/calendar-layout.js', 'modules/parts-order.js', 'js/inspection-actions.js', 'modules/keys.js', 'js/idle-lock.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdfjs/pdf_viewer.css',
  'supabase/functions/_shared/lockout.js', 'supabase/functions/_shared/drag-verify.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
const CDN = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/dist/umd/supabase.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.3.2/papaparse.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.allSettled([
      ...SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' }))),
      ...CDN.map((u) => cache.add(new Request(u, { mode: 'cors', cache: 'reload' }))),
    ]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const ours = url.origin === self.location.origin;
  if (!ours && !CDN.includes(req.url)) return;                    // the API and everything else go straight to the network
  if (ours && /\/(private|\.git)\//.test(url.pathname)) return;
  if (ours && url.pathname.includes('/models/')) return;         // 3D models are big and read with progress: the browser's own HTTP cache keeps them
  if (ours && url.pathname.includes('/manuals/')) return;        // large, range-loaded and already protected: the browser's own HTTP cache handles them
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (e) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const shell = await cache.match('index.html'); if (shell) return shell; }
      return new Response('Offline', { status: 503, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
