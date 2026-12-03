# Maskinpark

A quiet, Google-like web app (Swedish UI, light/dark) for a mechanical workshop's machine fleet: what each machine is, what has been done to it, what is due, when it is free, and a public QR page for customers. Static front end (no build step) + Supabase (Postgres, Auth, Edge Functions) + a second-vendor backup mirror + a tamper-evident audit log anchored on Bitcoin.

> **No real data, names, addresses or phone numbers belong in this repository.** Contact details live in the database (Admin > Inställningar). Secrets live in Supabase / GitHub secrets. `private/` and `.claude/` are git-ignored.

## Try it now (no database, no accounts)

```
npm install
npm run serve          # http://127.0.0.1:5173
```

With `js/config.js` left empty the app runs in **demo mode**: everything is stored in your browser, clearly labelled, and not secure. Demo logins: `admin@demo.local` / `mekaniker@demo.local`, password `demo`. Try: scan page `#/m/IC325-1`, the calendar (drag over days or hours), an inspection checklist, catalogue search (`714 842`, `kolvtatning` → "Menade du…?"), the log console (Ctrl+Alt+L), Admin, and Granskningslogg → *Verifiera kedjan*.

## What is in it

| Area | What it does |
|---|---|
| **Public QR page** (`#/m/IC325-1`, no login) | Name, model, free / rented + **days remaining**, manual link, **Förläng hyran** (prefilled mail, SMS or call), call/SMS/mail the contact, share, subscribe to updates. Never shows repair history, notes, serial or order numbers. |
| **Mechanic view** (QR scan while logged in) | Name, type, serial, order number, notes, assigned mechanic (default: everyone), availability tab, history, service-due list from the manual, inspections. |
| **Machine numbers** | Model code + running number (`IC325-1`, `IC325-2`, `IC650-710-3`). Never reused, even for archived machines. |
| **Inspections** | Two seeded templates (*Inkommande besiktning*, *Före utlämning*), circular tick-boxes, notes, "Klar / nästa punkt". Editable for **24 h, then locked** (enforced by the database). |
| **Calendar** | Month and week view, drag to select days/hours, exact date+time dialog, Swedish red days and eves computed offline, cancel instead of delete. |
| **Catalogue** | CSV import from the stock app (admins), exact search first (`714.842` = `714 842` = `714842`), similar next, **Menade du…?** |
| **Admin** | Invite users, set roles, disable, send password-reset links, models (+ manual URL), workshops, contact / country list / SMS gateways, mail to subscribers. |
| **Logs** | Browser log console with **one-click copy all**; admin-only, read-only audit log with *Verifiera kedjan*. |
| **Theme** | System default, remembered light/dark. |

Roles: **customer** = no account (public page only) · **mechanic** = reads the fleet, writes service records, inspections, calendar, notes · **admin** = + machines, models, products, users, settings, reads the audit log. **Nobody** can edit or delete audit rows or service records.

## Going live (once, in this order)

1. **Create the Supabase project** (new, separate from any other app). In *Authentication*: turn **off** "Allow new users to sign up" (accounts come only from Admin > Bjud in); set the Site URL to your page's address.
2. **SQL Editor:** run `supabase/schema.sql`, then `supabase/seed.sql`. Create your own user (Authentication > Users > Add user), then run `select public.bootstrap_first_admin('you@example.com');` (works exactly once). Run `supabase/schema_audit.sql` – every row should say `ok` (#14 stays a TODO until the manual-extract tasks are verified).
3. **Gmail for outgoing mail:** a dedicated Google account with 2-step verification and an **app password**. Set the function secrets:
   `supabase secrets set GMAIL_USER=… GMAIL_APP_PASSWORD=… MAIL_FROM_NAME=Maskinpark ALLOWED_ORIGINS=https://<your-pages-origin> SITE_URL=https://<your-pages-url> FUNCTION_URL=https://<ref>.supabase.co/functions/v1/fleet-mail THROTTLE_SALT=<random> CHALLENGE_SECRET=<random>`
   then `supabase functions deploy login-gate admin-users fleet-mail` (config in `supabase/config.toml`).
4. **Connect the app:** put the project URL and the **anon** key (public) in `js/config.js`. Never the service_role key.
5. **GitHub Pages:** Settings > Pages > deploy from `main` / root. Add repository **variables** `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
6. **Check the country filter once:** after deploy, open the site from your own network and confirm login works; if a login says "Åtkomst nekad" for you, Supabase's edge did not send a country header – tell the developer, the filter then needs another source (it fails *closed* for logins by design).
7. **Backups (second vendor):** create an Nhost (or any Postgres) project; run `supabase/mirror_reader.sql` on Supabase (choose a password); add GitHub secrets `SOURCE_DATABASE_URL` (Supabase *pooler* string for `mirror_reader`) and `TARGET_DATABASE_URL`. The `mirror` workflow then copies nightly.
8. **Anchoring:** nothing to configure beyond step 5 – the `anchor` workflow stamps the audit log's head on Bitcoin daily (OpenTimestamps; free; no coins).
9. **Manuals → service tasks:** the 120 seeded service tasks are an **AI extract** of the HÄNY manuals (via Google's notebook tool) and are all *unverified*. A mechanic checks each against the page shown and taps *Verifiera*.

## Security design (layers, cheapest first)

1. **Obscurity:** `noindex` meta + `robots.txt` disallow, no sitemap, neutral name, no company details in the code or page source.
2. **Edge rules** (Edge Functions): country allow-list (default SE + NO, editable), per-account **and** per-address login throttle with growing delay, lockout, drag-to-verify slider after 3 failures. The slider is friction; the delay and lockout are the real brake.
3. **Database is the authority:** row level security on every table, no table access for `anon`, role changes only through `admin_set_role()` (no self-promotion, never the last admin), column-level grants, NULL-proof helper functions, pinned `search_path`, `SECURITY DEFINER` functions with checks inside.
4. **No SQL injection by construction:** the app only calls PostgREST / RPC with bound parameters; there is no string-built SQL anywhere.
5. **Input:** every text is cleaned (control/bidi/zero-width characters removed, length-capped) in the browser *and* limited by `CHECK` constraints; links must be http(s); everything shown goes through an escaping template tag; no inline handlers; CSP + Subresource Integrity on every library.
6. **Nothing is deleted:** archive/cancel instead of delete; service records and the audit log are insert-only (trigger **and** no grant).
7. **Tamper evidence:** see below.

**Honest limits.** The country filter covers the Edge Functions and the app, not the database's own REST API. A slider can be faked by a script. A database *superuser* (anyone holding the service key or the project password) can edit any table – which is exactly why the log is hash-chained, mirrored and anchored: such an edit becomes *detectable*, not impossible. Mining a coin in the browser was considered and rejected: it earns nothing, and browsers and antivirus flag it as malware.

## The tamper-evident log

Each audit row stores `hash = sha256(previous hash + row text)`. Change, remove or re-order any row and every later hash breaks. Three independent checks:
- **Verify in the app** (Loggar > Granskningslogg > *Verifiera kedjan*): the database recomputes it **and** your browser recomputes it from the stored text.
- **Mirror** (second vendor): the nightly job refuses to copy if the mirror's newest row differs from the source – which catches even a *consistent* rewrite of the whole chain – and keeps its own append-only copy.
- **Bitcoin anchor:** each day's head hash is timestamped (`anchors/*.ots`) and re-checked against the database every night. A rewrite cannot be back-dated past a Bitcoin block.

**Incident** (a "TAMPERING DETECTED" issue appears): treat the primary as compromised, rotate the database password and API keys, restore from the mirror (see `mirror/mirror_schema.sql`), re-invite users, and keep the anchors as evidence.

## Development

```
npm test              # modules, shared server logic, mirror (47 + 9 + 5 tests)
npm run test:schema   # the whole schema in an embedded Postgres: RLS, escalation, audit log, 24 h lock (78 checks)
npm run test:audit    # supabase/schema_audit.sql on a fresh install
node scripts/gen-seed.mjs   # regenerate supabase/seed.sql from modules/seed-service.js + modules/checklist.js
```

`modules/` = pure, unit-tested logic (holidays, numbering, availability, search, hash chain, …) · `js/` = the app · `supabase/` = schema, seed, audit query, Edge Functions (`_shared` is tested) · `mirror/` + `scripts/` = backup and anchoring · `.github/workflows/` = tests, keep-alive (the free plan pauses idle projects), mirror, anchor.

## Not built yet (on purpose)

OCR of the manuals with clickable part numbers · ordering parts by mail from the catalogue · Sinch (the mail sender is already behind `MAIL_PROVIDER`) · customer accounts · a paid-plan switch (the only guarantee against the free plan pausing).
