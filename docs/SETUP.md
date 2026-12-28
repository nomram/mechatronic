# Setup, step by step

Do these in order. About an hour for steps 1-6; the backup (step 7) can wait a day. Until then the app keeps working in demo mode.

**Rules that keep it safe**
- Passwords and keys go only into the Supabase and GitHub forms and the files in `private/setup/`. Never into a chat, an e-mail or a file you commit.
- Only the **publishable** key is public. You never need the **secret** key. Type the database password only if the `link` command in step 4 asks for it.

## 0. Prepare the files (2 minutes)

In the project folder:

```
npm install
npm run setup:files
```

This makes `private/setup/` (never committed, never published):

| File | For |
|---|---|
| `1-database.sql` | the whole database, one paste |
| `2-first-admin.sql` | makes your own account the first administrator |
| `3-check-database.sql` | checks that the database is locked down |
| `4-backup-role.sql` | the read-only account for backups, password already filled in |
| `secrets.env` | the server settings; random values filled in, **you type the two Gmail lines** |
| `mirror-password.txt` | the backup account's password (needed once, in step 7) |

## 1. Create the Supabase project

1. [supabase.com](https://supabase.com) > New project, free plan, region in the EU (Stockholm if offered). Save the database password in a password manager.
2. **Authentication > Sign In / Providers:** turn **off** "Allow new users to sign up".
3. **Authentication > URL Configuration:** *Site URL* = the `SITE_URL` line in `secrets.env`. Under *Redirect URLs* add that same address followed by `/reset.html`.
4. Note two public values: the **Project URL** (`https://<ref>.supabase.co`) and, under **Settings > API Keys**, the **publishable key** (`sb_publishable_...`).
5. Run `npm run setup:files -- <ref>` so `secrets.env` gets your project's address (what you typed is kept).

## 2. Database

In **SQL Editor**, paste and run, one at a time:

1. `1-database.sql` (once).
2. **Authentication > Users > Add user:** your own e-mail and a strong password.
3. `2-first-admin.sql`, after putting that e-mail between the quotes. It works exactly once.
4. `3-check-database.sql`: every row should say `ok`. Row 14 stays a TODO until the service tasks have been checked against the manuals (step 8).

## 3. Gmail for outgoing mail

1. Create a **new** Gmail account used only for this app.
2. Turn on **2-Step Verification**, then create an **app password** ([myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)).
3. Open `private/setup/secrets.env` in a text editor and fill in `GMAIL_USER` and `GMAIL_APP_PASSWORD` (the 16 letters without spaces). Save.

## 4. Server functions

Needs Node.js 20 or later. In the project folder:

```
npx supabase@latest login
```
```
npx supabase@latest link --project-ref <ref>
```
```
npx supabase@latest secrets set --env-file private/setup/secrets.env
```
```
npx supabase@latest functions deploy login-gate
```
```
npx supabase@latest functions deploy admin-users
```
```
npx supabase@latest functions deploy fleet-mail
```
```
npx supabase@latest functions deploy assistant
```

- If a deploy asks for Docker, add `--use-api` to the command.
- If `npx` will not run the tool, install it with [Scoop](https://scoop.sh) instead: `scoop bucket add supabase https://github.com/supabase/scoop-bucket.git`, then `scoop install supabase`, and write `supabase` instead of `npx supabase@latest`.

Optional, after `login-gate` is deployed: **CAPTCHA protection**, so that nobody can sign in, sign up or ask for password mail by calling Supabase directly. Add a free [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) widget with your site's host name, then in Supabase under **Authentication > Attack Protection** enable CAPTCHA, choose Turnstile and paste the widget's **secret key**. The app itself needs no site key. Sign in once afterwards to check; switching it off again undoes it.

## 5. Publish the app connected to your project

On GitHub, in the repository:

1. **Settings > Pages > Source:** GitHub Actions.
2. **Settings > Secrets and variables > Actions > Variables** (the *Variables* tab, not *Secrets*): add `SUPABASE_URL` (the Project URL) and `SUPABASE_PUBLISHABLE_KEY`. The build refuses a secret key.
3. **Actions > pages > Run workflow.**

## 6. Check it

```
npm run setup:check -- https://<ref>.supabase.co <publishable key>
```

It looks from the outside, as a visitor would: database there, tables closed, sign-up off, all four functions answering your address, your country allowed, site connected. Every `FIX` line says what to do.

Then, in the app, signed in as yourself:

- [ ] **Admin > Inställningar:** contact name, phone and e-mail for the public QR page; the parts supplier's address; allowed countries.
- [ ] **Admin > Användare > Bjud in:** invite one mechanic and check that the mail arrives (look in spam the first time).
- [ ] Add one real machine, print its QR label, scan it with a phone that is not signed in, then sign in: you should land on that machine.
- [ ] **Loggar > Granskningslogg > Verifiera kedjan** says the chain is whole.

### Before you invite the others

Tell them, in person:

- The invitation comes from the app's Gmail address. Say so beforehand, so nobody learns to click unexpected password links.
- Log in from the app on your home screen and scan machines with **Skanna** inside it. Never type your password on a page a sticker led you to.
- On a shared tablet, do not tick *Kom ihåg mig*, and use *Byt användare* when you hand it over. Your name goes on what you sign.
- What is recorded about you: your name and e-mail on what you sign, change and log in to, in a log that cannot be edited.

## 7. Backup to a second provider

1. Create a free [Nhost](https://nhost.io) project (or any other Postgres database) and copy its connection string.
2. In Supabase's **SQL Editor** run `4-backup-role.sql`.
3. In Supabase, copy the **session pooler** connection string (the *Connect* button). Change the user to `mirror_reader.<ref>` and the password to the one in `mirror-password.txt`.
4. GitHub **Settings > Secrets and variables > Actions > Secrets**: `SOURCE_DATABASE_URL` (from point 3) and `TARGET_DATABASE_URL` (from point 1).
5. **Actions > mirror > Run workflow** and see that it turns green. Run **keepalive** and **anchor** once the same way.

The jobs and `restore.mjs` check every database's certificate. Supabase hosts are checked against Supabase's own authority (`scripts/lib/supabase-ca.crt`, valid to April 2031), everything else against the public authorities. A host that signs its own certificate needs its authority as PEM text in the environment variable `DB_CA_CERT` (in a workflow, add it to the step's `env`). A job failing with *self-signed certificate* or *unable to get local issuer certificate* means the check is doing its work: find out why before changing anything.

### Daily backup to a bucket at another provider (free)

Every night (03:17 UTC) the job `backup` writes an **encrypted** copy of all data into a private bucket at a provider other than Supabase and GitHub. It goes to the **Nhost** Postgres (and, if you like, also to a bucket). Two files are kept and nothing else: **daily.bkp** (tonight's, replacing last night's) and **keep.bkp** (held 14 days, then replaced by the newest). The file is read back and opened before it is stored, downloaded again after the upload and compared, and a copy that is empty or less than half the size of the last good one is refused (the old files stay). A failed night opens a GitHub issue (an e-mail).

1. **Nhost** (the same account as the mirror in section 7 can be used): create a project, copy its Postgres connection string into the secret `BACKUP_TARGET_DATABASE_URL`. The first run creates the table `backup.files`. *Optional second copy in a bucket:* **Backblaze B2** (10 GB free, no card needed): *Buckets > Create a Bucket*, **Private**, then *Application Keys > Add a New Application Key* limited to that bucket (read and write). Note the bucket's **S3 endpoint** (e.g. `https://s3.eu-central-003.backblazeb2.com`), the key id and the key. **Cloudflare R2** (10 GB free) works the same: endpoint `https://<account>.r2.cloudflarestorage.com`, region `auto`.
2. Make the key: `node scripts/backup-key.mjs`. **Put it in the administrators' password manager** and in GitHub. Without it nobody can open the files, and we cannot recover it.
3. GitHub **Settings > Secrets and variables > Actions > Secrets**: `BACKUP_KEY`, `BACKUP_TARGET_DATABASE_URL` and, only if you use a bucket, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET` (and `BACKUP_S3_REGION` if the provider wants one). `SOURCE_DATABASE_URL` is the one the mirror already uses.
3b. **Nhost pauses a free project after a week of inactivity** (the free plan allows one project, [Nhost pricing](https://nhost.io/pricing)). The workflow `keepalive-nhost` therefore runs every day at 05:41 UTC with the same secret: it asks the database a real question and calls the project's own services, and if the project is already paused it fails and opens the issue "Nhost keep-alive is failing" (an e-mail) - then press unpause in the Nhost dashboard. Nhost does not say what counts as activity, so this is a safeguard, not a guarantee; a paid plan cannot be paused.
4. Run `supabase/live-backup.sql` once (the read-only role may read a few more tables), then **Actions > backup > Run workflow**.
5. **Try a restore now, not when you need it**: run `node scripts/restore.mjs --from-db --info` (it asks for the Nhost connection string and the key, with the typing hidden; `--name keep.bkp` checks the 14-day copy). With a bucket, download the file and use `--file daily.bkp` instead.

**Restore**: create a new Supabase project, apply `supabase/schema.sql`, then `TARGET_DATABASE_URL=<its connection string> node scripts/restore.mjs --file keep.bkp --key <key> --restore`. The backup holds the data, not the logins (Supabase Auth is not copied, and no passwords are stored anywhere in it): invite the users again.

**If Supabase is down and you need the data now: Nödläge.** On the login page the link *Nödläge* opens the newest backup file in the browser (file + key), read only, so mechanics can still see machines, bookings, service history, parts and the catalogue. Only a person who holds the key can open it, nothing is saved, and the copy disappears when the tab is closed. It does not log anyone in to Supabase and it cannot change anything.

## 8. Later, when you like

- Check the 120 service tasks against the manual pages and tap **Verifiera** on each (they are an unverified AI extract).
- Upload the real manuals: **Admin > Modeller > Ladda upp manual (PDF)**.
- Shared AI key: **Admin > AI** (a free Groq key). The offline model is separate: see `ml/README.md`.

## Keep it healthy

- [ ] Add a second person who watches the repository (**Watch > All activity**), so the alarm issues do not depend on you alone.
- [ ] Twice a year: restore the backup into a spare database and look at it. There is no restore script yet, so book time the first time.
- [ ] Once a year: refresh the country ranges (the country filter compares the visitor's address with built-in registry ranges; nothing is stored). Download `https://ftp.ripe.net/pub/stats/ripencc/delegated-ripencc-latest`, run `node scripts/build-country-ranges.mjs <that file>`, then redeploy the four functions. A country outside SE, NO, DK, FI needs its code added as a second argument.
- [ ] Once a year, and when someone with access leaves: change the Gmail app password, the Groq key and the backup role's password.

## If something goes wrong

| You see | Usually means |
|---|---|
| Login says "Åtkomst nekad från den här platsen" | the country filter; run the check in step 6 |
| No mail arrives | the two Gmail lines; set the secrets again after fixing them |
| The site still says *Demoläge* | the two variables are missing, or the `pages` workflow has not run since you added them |
| "Keep-alive is failing" issue on GitHub | the free project is paused: press *Restore* in Supabase |
