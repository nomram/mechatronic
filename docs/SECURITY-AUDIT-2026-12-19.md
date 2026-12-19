# Security audit, 2026-12-19

Scope: the whole repository (front end, Edge Functions, SQL, workflows) and the live Supabase project (read-only queries). Method: code review of every
place that writes HTML, every Edge Function, every database function and policy, a secret scan, a dependency audit (`npm audit`: 0 known
vulnerabilities), and checks against the live database (grants, row level security, functions that `anon` may run).

## Fixed in this change

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | Medium | **Any mechanic account could mail every subscriber** (`fleet-mail` action `broadcast`, the screen is admin only but the function was not) and **send a text to any phone number** (`sms`, unused by the app). A stolen mechanic login meant spam or phishing from the company address, or SMS fraud through the gateways. | Both actions are now administrator only on the server. |
| 2 | Low | Parts orders had no brake: one account could flood the warehouse mailbox and the phone gateways. | 12 orders per person per hour. |
| 3 | Medium | **`login-gate` fell back to a published default secret** (`change-me`) when `THROTTLE_SALT` / `CHALLENGE_SECRET` were missing: the hashes in the audit log become reversible for known addresses and the slider challenge could be forged. Both are set on the live project, so nothing was exposed, but a re-deploy to a new project would have been weak without any warning. | The function refuses to run (500) unless both secrets are set and at least 16 characters. |
| 4 | Medium | **Type confusion in the HTML template tag**: `html\`\`` treated any object with a `__raw` key as trusted markup. A JSON value from the database or a restored backup that carried such a key would have been written to the page unescaped. No such value exists today, but it is one forgotten `${row.value}` away from stored XSS. | Only objects made by `raw()` are markup (a `WeakSet`); everything else is escaped. Test added. |
| 5 | Low | **CSP allowed whole CDNs** as script sources (`cdnjs.cloudflare.com`, `cdn.jsdelivr.net`): either host serves other people's code (cdnjs carries libraries that run markup as code), which defeats the CSP if an injection is ever found. | cdnjs limited to the two library paths in use; jsdelivr limited to `/npm/` (no `/gh/`, no `/combine/`). All four libraries still load (checked). Every external `<script>` already has an `integrity=` hash. |
| 6 | Low | **Shared devices**: signing out left the person's own Groq key, the assistant conversation, drafts and the parts basket in the browser for the next person. | Signing out (and the idle sign-out) removes them (`js/private-data.js`). Theme, text size and the guide stay. |
| 7 | Low | `search_products` was executable by `anon` (it checks `is_staff()` inside, so no data came out, but it was a second lock missing). | `supabase/live-lockdown.sql`: revoked from `anon`. Schema test added. |
| 8 | Info | `supabase/.temp/linked-project.json` (organisation id) had been committed. | Untracked and ignored. |

## Checked and fine

* **XSS**: every `innerHTML` / `insertAdjacentHTML` site was reviewed. User text only reaches the page through `html\`\`` (escapes `& < > " ' \``), `esc()`, or `renderChat()` (escapes first, then applies a fixed set of formats; links only to manuals and machines that exist). Links that carry a stored URL (`manual_url`, product `link`) are checked by the database (`^https?://`) and by `cleanUrl()`. Message pictures must be JPEG data URLs (checked in the database). No inline handlers, no `eval`, no `document.write`.
* **Injection**: no SQL is built from strings in the app; the Edge Functions use the Supabase client. All `security definer` functions (72) set `search_path`. Mail: addresses must be plain, header text has line breaks removed, so no extra recipients or headers.
* **Access control (live database)**: every table has row level security; `anon` has no table privileges at all and can run only twelve functions, all meant for the customer's QR page. Direct writes by signed-in users are limited to named columns (profiles: only `display_name`; machines: no role, token or host columns), settings / models / tasks / workshops need an administrator. Every other function checks `is_staff()` / `is_admin()` / `auth.uid()` inside.
* **Edge Functions**: `admin-users` verifies the caller's token and an active admin; `assistant` needs an active staff member, country check, hourly limit; `status-notify` accepts no input that decides what is sent. Origins are checked. Responses never include internal errors.
* **Assistant**: its write actions are proposals shown on a card and run only after a click, re-check the person's role first, and use the normal API (so database rules and the audit log apply). Text from manuals or the catalogue can therefore not make it do anything by itself.
* **Cross-window messages** (the call iframe) check `origin` and `source`.
* **Service worker** never caches API calls.
* **CI**: actions pinned to commit hashes, secrets only in the scheduled / manual workflows, none in the pull request workflow.
* **Secrets in the repository**: none found (the only JWT-shaped string is the warehouse app's public `anon` key).

## Not fixable in code - decide and act

1. **The login throttle can be bypassed.** `login-gate` (lockout, slider, country list) is the app's own front door, but Supabase Auth's own `/auth/v1/token?grant_type=password` stays reachable with the public key, so someone who guesses passwords directly only meets Supabase's built-in rate limits. Mitigation: long passwords for everyone (set the minimum length to 12 or more under *Authentication → Policies*), turn on leaked-password protection, and ask administrators for a second factor (*Authentication → Multi-Factor*). Keep public sign-up OFF.
2. **Server-side deploy of the fixes above** (`fleet-mail`, `login-gate`, `live-lockdown.sql`) has to be done by someone with the Supabase login:
   `npx supabase db query --remote=ieokzyjyyxzvymtvuych -f supabase/live-lockdown.sql --yes`, then
   `npx supabase functions deploy fleet-mail --project-ref ieokzyjyyxzvymtvuych --use-api` and the same for `login-gate`.
3. **Residual CSP risk**: `style-src 'unsafe-inline'` (inline styles are used widely; this cannot run script) and `https://cdn.jsdelivr.net/npm/` (any npm package) - kept because the OCR worker loads its engine from there. Self-hosting that library would close it.
4. A pending-role user is created for every invited address before the role is set; if the role call fails the account stays (harmless, no access).
5. The customer help-call functions are public by design: someone who scans a machine's QR code can fill the request quota (60 an hour) and make the call button show "nobody available" for a while. Low impact, fixes itself.
6. `fleet-mail` and `assistant` still hash their throttle keys with a fallback salt when the secret is missing (the secret is set today). Only the login function now refuses to run without it.
