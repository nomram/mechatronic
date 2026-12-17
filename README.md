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
| **Public QR page** (`#/q/<24 random hex characters>`, no login) | The label holds a **random token per machine**, never the machine number, and there is no public list of the fleet: a customer can only open the machine whose label they hold. An admin can replace a token (*Byt kod* on the label page) if a label leaks. Shows the main picture, name, model, free / rented + **days remaining**, manual link, **Förläng hyran** (prefilled mail, SMS or call), call/SMS/mail the contact, share, subscribe to updates. Never shows repair history, notes, serial or order numbers. |
| **Mechanic view** (QR scan while logged in) | Name, type, serial, order number, notes, assigned mechanic (default: everyone), availability tab, history, service-due list from the manual, inspections. |
| **Machine numbers** | Model code + running number (`IC325-1`, `IC325-2`, `IC650712-3`). Never reused, even for archived machines. |
| **Inspections** | Two seeded templates (*Inkommande besiktning*, *Före utlämning*), a finding per point (OK / Fel / Ej aktuell), notes. A signed point locks after **24 h**, a finished inspection for good (enforced by the database). |
| **Calendar** | Month and week view, drag to select days/hours, exact date+time dialog, Swedish red days and eves computed offline, cancel instead of delete. |
| **Catalogue** | CSV import from the stock app (admins), exact search first (`714.842` = `714 842` = `714842`), similar next, **Menade du…?** |
| **Admin** | Invite users, set roles, disable, send password-reset links, models (+ manual URL), workshops, contact / country list / SMS gateways, mail to subscribers. |
| **Logs** | Browser log console with **one-click copy all**; admin-only, read-only audit log with *Verifiera kedjan*. |
| **Manuals** | Encrypted PDFs stored in the repository, opened in the app (`#/manual/IC325`): page 1 shows at once, the rest streams in order in the background. Reader: previous/next/first/last, jump history (Back/Forward), rotate a page or all (remembered), fit width/page and zoom, night mode, focus mode, the manual's own contents list, search, select a part number → *Sök i katalogen*, full original PDF download. |
| **Annotations** | Pen, highlighter, text notes, eraser, undo/redo on the manual. Saved only in your own browser, in your personal library (*Mina anteckningar*), never in the cloud; export/import as a file to back up or move to another device. |
| **Assistent** | Ask in Swedish (typing or voice) about the fleet and the manuals; answers cite pages ([IC325 s.161]) that open the manual there. Drafts checklists and messages. Works without any AI key as manual search. |
| **Theme** | System default, remembered light/dark. |
| **Installable** | Works as an app on iOS and Android (Add to Home Screen), keeps what was loaded when the signal drops. |

Roles: **customer** = no account (public page only) · **mechanic** = reads the fleet, writes service records, inspections, calendar, notes · **admin** = + machines, models, products, users, settings, reads the audit log. **Nobody** can edit or delete audit rows or service records.

## Going live

**Follow [docs/SETUP.md](docs/SETUP.md)**: Supabase project, database, Gmail, the four server functions, GitHub Pages, backup. Two helpers do the fiddly parts:

```
npm run setup:files    # writes private/setup/: one-paste SQL, random server secrets, the backup role (never committed)
npm run setup:check -- https://<ref>.supabase.co <publishable key>   # checks the finished setup from the outside
```

Notes: the app uses Supabase's **publishable** key (the older anon key works too) and the build refuses a secret or service_role key. The functions check their callers themselves (`supabase/config.toml`). A GitHub project site cannot serve its own `robots.txt` (search engines read it only at the domain root), so non-indexing relies on the `noindex` tags and on the manuals being encrypted.

## Manuals and the assistant

**Encrypted manuals on GitHub.** `node scripts/encrypt-manual.mjs "Manual IC325.pdf" IC325` cuts the PDF into 64 KB blocks, encrypts each with AES-256-GCM (authenticated, so a changed or reordered block is rejected), stores them in volume files under `manuals/IC325/` (each under GitHub's 100 MB limit) and writes the key to `private/manual-keys/` (git-ignored). Search engines and scrapers only ever see noise. Commit the folder, then in the app (Admin > Modeller) paste the key: it goes into the database, and only logged-in staff - or anyone scanning the QR code, if you tick *Offentlig* - can fetch it. The viewer reads just the blocks it needs with HTTP Range requests, so page 1 appears after one small request and PDF.js then pulls the rest in order while you read (it does not wait for the whole file); *Ladda ner* fetches everything and gives back the original PDF byte for byte, verified by checksum. The same command also extracts the manual's text (PDF.js) into an encrypted `txt-*.bin` index for the assistant, and warns about pages that are scans without a text layer (those need OCR first).

**Text messages (Tele2 email-to-SMS).** Staff can add their own mobile number under the account menu > *Mitt mobilnummer (SMS)*, tick *Skicka SMS till mig* and send themselves a test. An admin can then text everyone who opted in (Admin > Utskick > *SMS till personalen*, max 160 characters). The text goes out as a mail to `<number>@sms.tele2.se` through the same Gmail account as the other mail (the template is in Admin > Inställningar > SMS via e-post; more operators = one more template per line). Limits: it works only for numbers that are currently on Tele2 (a ported number goes to its new operator and is lost), nobody can reply, the receiver sees the sender mail address, and a gateway mail going out is not proof that the text arrived. Numbers live in their own table (`staff_phones`): readable only by the owner and admins, never written to the audit log, not copied to the backup.

**One manual per model, plus more documents.** A machine shows the manual of its model: IC310-2 opens the IC310 manual, IC325-1 the IC325 one. Besides that, each model can carry further documents (spare parts list, electric and hydraulic circuit, remote control ...): Admin > Modeller > open the model > *Fler dokument* (a code such as `MRC30-SPARE` and a title, then the same upload steps). Each document has its own key and its own *Offentlig* switch, shows up as its own button on every machine of that model (and on the QR page when public), and is removed again with *Ta bort* (the files and key stay, so it can be put back).

**Annotations stay with you.** Strokes and notes are stored in the page's own unrotated coordinates, so they stay on the same spot when you zoom or rotate. They live in the browser's IndexedDB under your user id and are tied to the exact manual version (its SHA-256), so a replaced manual never gets misplaced marks. Browsers can discard site data (clearing history; some phones after weeks unused unless the app is installed), so *Mina anteckningar* offers Export/Import. Burning annotations into a downloadable PDF is not built yet.

**The assistant is a small free "NotebookLM".** A question is answered in three steps: (1) *search* - BM25 keyword ranking over the manuals' text in your browser, plus a built-in Swedish/English/German glossary (so "kolvtätning" finds "piston seal"), part numbers match however they are typed; (2) *fleet snapshot* - machines, availability, what is due, bookings, open inspections; (3) *answer* - the offline model (or, as backup, a Groq model) writes the reply from those passages and cites pages. No vector database or embedding model is needed: for roughly 1 000 pages the text is a few MB (encrypted, cached by the browser), the index builds in well under a second and a search takes a few milliseconds. With no key, or when Groq's free limit is reached, the best passages are shown directly - the knowledge half never costs anything and never goes silent. A key can be **shared** (Admin > AI; stored so that nobody, admins included, can read it back; the server enforces model allow-list, reply length and 40 questions per person per hour) or **personal** (Assistent > settings; kept only in that browser). What it does not do: it cannot change anything, read images/diagrams in the PDFs, or understand scanned pages without OCR; a semantic (embedding) search would help paraphrased questions but needs a 100+ MB model in the browser, so it is deliberately left out.

**Upload a manual from the app (admins).** Admin > Modeller > open a model > *Ladda upp manual (PDF)*. The PDF is processed **in your browser** - nothing is sent anywhere while it runs: the text of every page is read (PDF.js), pages that are only images are read with OCR (Tesseract.js: Swedish + English + German; the engine and language files are downloaded once from jsDelivr / tessdata.projectnaptha.com and cached), a search index is built, and PDF + index are encrypted with a fresh key. Expect several seconds per scanned page, so use a computer and keep the tab open (the screen is kept awake and rendering continues in a background tab). Then choose when and how to publish: **Publicera nu** commits the *encrypted* files to this repository through GitHub's API (one commit, authored with your GitHub **noreply** address, never a private e-mail) and registers the key in the database - the Pages workflow then redeploys by itself; **ZIP** gives you the same files to commit by hand; **utkast** keeps the result in this browser until a better moment (on Wi-Fi, with the token at hand). Publishing needs a GitHub **fine-grained personal access token**: only this repository, permission *Contents: Read and write*, a short expiry; it is typed in only for that moment, kept in memory, never stored or logged, and the publisher refuses to write any path except `manuals/<MODEL>/{manifest.json, text.manifest.json, vol-NNN.bin, txt-NNN.bin}`. New machines are added the usual way once the model exists.

**The offline assistant (own model, optional).** `ml/` holds the pipeline that turns Qwen2.5-3B-Instruct into a WebLLM/MLC `q4f16_1` model (about 1.9 GB), uploads it to Cloudflare R2 (+ Hugging Face as fallback) and prints the `LLM_CONFIG` JSON; put that in a repository **variable** `LLM_CONFIG` and the Pages build wires it in (and adds the model hosts to the page's `connect-src`). On a device with WebGPU the assistant then downloads the model once (with progress), runs it in a Web Worker, and answers in Swedish from the retrieved manual passages with JSON tool calls (search manuals, search articles, machine status, open a page). It is the **default** engine; Groq is the backup (personal or shared key), and plain manual search is the floor. See `ml/README.md`. The scripts there have **not been run yet** (no Python/GPU on the development machine): run them in Colab or on a Linux box, and check the model's licence before publishing it.

**Pictures.** Each machine can have 1-5 pictures (admins and mechanics): add from the phone's camera or gallery, choose the main picture, change the order, remove. They are shrunk in the browser (1280 px and a 480 px copy, location data dropped) and stored in the database, so the backup mirror carries them. Only the main picture's small copy is shown on the public QR page.

**Inspections, incoming machines and parts.** *Ta in maskin* (overview) starts the incoming inspection and records who took the machine in; if the machine is booked as rented it asks whether to end the rental, and it shows as *Besiktas* (not free) until the inspection is finished. Each point gets a finding - **OK**, **Fel** (with a note saying what) or **Ej aktuell** - **signed** with who and when by the database, so the client cannot forge it. Only the signer or an administrator can change or undo it, and 24 hours after the signature it is set like concrete. The screen shows whom you are signing as, with *Byt användare* for a shared tablet. A machine has one running inspection of each type; one started by mistake is **cancelled with a reason** (kept in the history, not counted). It can be paused, is finished only when every point is signed, asks first, and offers to start a repair when something failed. Nothing is deleted: a wrong service entry is **corrected** by a new one that points at it, and an hour reading that looks wrong is questioned before it is saved. The overview shows the **incoming machines like an order queue**, the **notes** with who wrote them (staff only - the public QR page never loads them) and the **parts to order**. *Starta service* books service from today; *Beställ del* searches the catalogue; *Skicka beställning* opens one order e-mail in your own mail program. Finishing or cancelling an inspection and booking a machine that is already booked ask first; ticking a point and removing a part can be undone for a few seconds instead. A login made without *Kom ihåg mig* (a shared tablet) ends after one idle month (and when the tab is closed); a remembered one never times out.

## Security design (layers, cheapest first)

1. **Obscurity:** `noindex` meta + `robots.txt` disallow, no sitemap, neutral name, no company details in the code or page source.
2. **Edge rules** (Edge Functions): country allow-list (default SE, NO, DK, FI, editable; the country is worked out from the visitor's address against built-in registry ranges - the address is never stored), per-account **and** per-address login throttle with growing delay, lockout, drag-to-verify slider after 3 failures. The slider is friction; the delay and lockout are the real brake.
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
npm test              # modules, retrieval, manual crypto, shared server logic, mirror, site build (150+ tests)
npm run test:schema   # the whole schema in an embedded Postgres: RLS, escalation, audit log, 24 h lock, secrets (124 checks)
npm run test:audit    # supabase/schema_audit.sql on a fresh install
node scripts/gen-seed.mjs   # regenerate supabase/seed.sql from modules/seed-service.js + modules/checklist.js
```

`modules/` = pure, unit-tested logic (holidays, numbering, availability, search, hash chain, …) · `js/` = the app · `supabase/` = schema, seed, audit query, Edge Functions (`_shared` is tested) · `mirror/` + `scripts/` = backup and anchoring · `.github/workflows/` = tests, keep-alive (the free plan pauses idle projects), mirror, anchor.

## Not built yet (on purpose)

- **Map and place:** each machine has a *Plats* card: a free-text place and an optional pin on an OpenStreetMap map (drag, zoom, click to pin, *Sök på kartan* finds an address through OpenStreetMap's Nominatim). Nothing is fetched from OpenStreetMap until someone opens the map. The columns `lat`, `lng`, `location_source` ('manual' now, 'gps' later) and `location_at` are ready for a GPS tracker integration that writes through its own database function.
- **Checklists on a keyboard:** while a machine is being inspected the big *OK på nästa punkt* button follows the scroll (above the phone menu on phones). Enter signs the selected point as OK and moves to the next one (in a note field it keeps the note first), the arrow keys move the selection back and forth without signing anything, and Enter on an already signed point just moves on.
- **Users added in the Supabase dashboard:** Authentication > Users > *Invite user* or *Add user* works too. Such a user is trusted and starts as an active **mechanic** (never as admin - only another admin can promote, in Admin > Användare). The invitation link lands on the start page and is passed on to the *choose your password* page. For the link to land in the right place, Authentication > URL Configuration must have Site URL `https://nomram.github.io/mechatronic` and that address plus `/**` in Redirect URLs. Public sign-up stays off.
- **Notifications:** the Edge Function `status-notify` mails and texts people when a machine changes status: came in to the mechanic, inspection passed (or with faults / cancelled), left for rent out, rental period ended, service started / done. Administrators get mail by default; everyone chooses mail and SMS under the account menu > *Notiser och mobilnummer* (a mechanic hears about machines they are responsible for or that have nobody assigned). Texts go as email to `<number>@sms.tele2.se` from the same Gmail sender. The function compares each machine with the state it last told about (first sight sends nothing); the app triggers a round a few seconds after a change made in it, and `.github/workflows/status-tick.yml` runs one every ~10 minutes for changes nobody makes in the app (a rental that starts or ends). New channels (push) = one more send step in the function and one more preference. Deploy: run supabase/schema.sql, then `functions deploy status-notify`.
- **Back, state and speed:** *Tillbaka* goes to the page you came from and names it; search text, filters and scroll position are still there when you return; the machine tabs replace the history entry so one back leaves the machine. Likely next pages (all pages after login, the manual from a machine page) are preloaded in idle time, never on a data-saver connection.
- **Webware link (todo):** the separate Webware inventory app (spare parts divided in kits and manufacturers, QR labels `#BTK/warehouse`). Idea: scanning a Webware item label finds the part in the catalogue (`products.btk` exists already, search does not match it yet), and Webware kits become part groups. Not started; decide the shape first.

OCR for scanned manual pages · automatically linking every part number in the manual text (selecting it already searches the catalogue) · reading images and drawings with a vision model · semantic (embedding) search · ordering parts by mail from the catalogue · Sinch (the mail sender is already behind `MAIL_PROVIDER`) · customer accounts · a paid-plan switch (the only guarantee against the free plan pausing).
