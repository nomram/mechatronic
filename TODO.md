# TODO (left over when the session ran out of budget)

Not verified in a browser / not done yet:

- [ ] **Theme switch** (`js/theme-toggle.js`, `.theme-toggle` in css/app.css): checked in the demo (light and dark look right, header click flips). NOT checked: the account-menu buttons *Systemet / Ljust / Mörkt* (`data-act="themeset"` in js/main.js), phone width, keyboard use, `prefers-reduced-motion`. The page fade `html.theme-fade` is unchecked too.
- [ ] **Live messages**: run `supabase/live-messages.sql` in the Supabase SQL editor (the chat page needs its tables/functions live). Not yet run.
- [x] status-notify Edge Function deployed (2026-12-18). Still to do: press "Testmejl" in the account menu and check that a mail arrives; if it complains about a missing secret, set it in Supabase > Edge Functions > Secrets.
- [ ] Mail/SMS notice for new chat messages (not built).
- [ ] Older open items: run the manual-title SQL, check Supabase Site URL / redirects, set the role of the previously invited user.
- [ ] `cycleTheme()` in js/theme.js is no longer used anywhere: delete it.
