# Set up your own

How to run Greenhill Laser for your own Lasersaur. Plan on an afternoon. You need:

- A Lasersaur with a Driveboard (any firmware from driveboardapp; 18.07 is fine).
- A Windows PC next to it, connected by USB. (The agent is plain Python and also runs on macOS
  and Linux, but the Desktop shortcuts and installer are Windows-only.)
- A free [Supabase](https://supabase.com) project (sign-in, database, file storage, live updates).
- Somewhere to host the website. [Vercel](https://vercel.com)'s free tier works; any host that
  runs Next.js (Node 20 or newer) does too.
- An email domain everyone signs in with (for example `@yourschool.org`). Only addresses at
  that domain can sign up.

The pieces fit together like this ([architecture](architecture.md)):

```
browser ──► website (web/) ──► Supabase ◄── agent on the laser PC (agent/) ──USB──► Driveboard
                                             └─ kiosk page on 127.0.0.1:8765 (Start is only here)
```

The laser PC only makes outbound HTTPS connections to Supabase; nothing on the internet can
reach it, and nothing on the website can start a cut.

## 1. Get the code and set your email domain

Fork this repo on GitHub (you'll want your own copy to deploy from), then clone it.

Sign-up is limited to one email domain. Change `greenhill.org` to yours **before** you create
the database:

| File | What to change |
|---|---|
| `web/lib/auth.ts` | `SCHOOL_DOMAIN`, and the "Please sign in with your @greenhill.org…" messages |
| `web/lib/admin.ts`, `web/components/auth/LoginForm.tsx` | The "@greenhill.org" messages |
| `supabase/migrations/20261023000000_initial_schema.sql` | The sign-up trigger (`'greenhill.org'` and its message) |
| `supabase/migrations/20261029173554_teacher_invites.sql` | The `role_invites` email check |
| Tests in `web/test/` and `supabase/tests/` | Example addresses, so the tests still pass |

A project-wide search and replace of `greenhill.org` covers all of it. Then run the tests:

```bash
cd web && npm install && npm test
cd ../supabase && npm install && npm test
```

(Editing a migration is fine here because your database doesn't exist yet. Once a migration has
been applied, add a new one instead.)

## 2. Create the database (Supabase)

1. Create a project at <https://supabase.com/dashboard>. Note the **Project URL**, the
   **anon (public) key** (Project Settings → API) and the project ref (the part before
   `.supabase.co`).
2. Apply the schema from the repo root with the [Supabase CLI](https://supabase.com/docs/guides/cli):

   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```

   This creates the tables, security rules, storage buckets, starter material presets and one
   machine called `lasersaur`.
   Don't use `supabase/deploy-migrations.sh` on a new project: it marks the first seven
   migrations as already applied (Greenhill applied those by hand) and would skip them.
3. **Authentication → Providers → Email**: enabled. Sign-in uses 6-digit codes, not links
   (school mail filters often click links and use them up).
4. **Authentication → Email Templates**: in **Magic Link** and **Confirm signup**, show the code
   with `{{ .Token }}`, for example `Your Lasersaur sign-in code is: {{ .Token }}`.
5. **Authentication → SMTP Settings**: set up your own email sender (Resend, SendGrid, your
   school's SMTP…). Supabase's built-in sender only allows a few emails an hour.
6. **Authentication → URL Configuration**: set **Site URL** to your website's address (step 3).

## 3. Put the website online

On Vercel: **Add New → Project**, import your fork, set **Root Directory** to `web`, and add two
environment variables:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Your Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Your anon key. **Never** the service-role key: the security rules rely on it being the public key. |

Deploy. Every push to your `main` branch redeploys it. To run it locally instead, put the same
two lines in `web/.env.local` and run `npm run dev` in `web/`.

## 4. Make yourself a teacher

1. Open the website and sign in with your email once, so your account exists.
2. In Supabase, **SQL Editor**, run (with your address):

   ```sql
   update public.profiles set role = 'teacher' where email = 'you@yourschool.org';
   ```

   The dashboard is allowed to do this; after that, teachers manage roles on the website
   (**Teacher → Users**, or **Add a teacher** by email).
3. Check the **Material presets** tab. The starter presets are Greenhill's settings for its tube;
   test and adjust them for your machine (the editor's **Shapes → material test grid** helps).

## 5. Create the laser PC's account

The agent signs in as its own account with a password.

1. Supabase → **Authentication → Users → Add user → Create new user**: an address at your
   domain (for example `laser@yourschool.org`), a long password, **Auto Confirm User** ticked.
2. On the website, **Teacher → Users**, set that account's role to **machine** ("Only for the
   laser PC's agent account").

## 6. Set up the laser PC

Follow [Laser PC setup](laser-pc-setup.md) with two differences:

- **Instead of the setup zip**, install [Git for Windows](https://git-scm.com/download/win) and
  clone your fork to `C:\GreenhillLaser`, so later updates are a `git pull`.
- **Create `C:\GreenhillLaser\agent\profile.local.json`** yourself, from
  `profile.local.example.json`:

  ```json
  {
    "serial_port": "COM3",
    "web_url": "https://your-site.vercel.app",
    "firmware_pin": "pick-a-teacher-pin",
    "job_source": {
      "type": "supabase",
      "supabase_url": "https://<your-project-ref>.supabase.co",
      "supabase_anon_key": "<anon key>",
      "machine_email": "laser@yourschool.org",
      "machine_password": "<the password from step 5>"
    }
  }
  ```

  This file holds the password: it's git-ignored, keep it that way. `serial_port` can be `""`
  to auto-detect (`python -m greenhill_agent list-ports` lists them). Every setting is
  described in [`agent/README.md`](../agent/README.md#configure).

Then do the setup guide's first start, limit-switch checks, **Initialize bed** and test cuts.

## Optional

- **Firmware update.** The agent works with the stock firmware. Version 26.01 in `firmware/`
  adds limit-switch back-off and fixes two Stop bugs; teachers can flash it (and restore 18.07)
  from the kiosk. Read [firmware.md](firmware.md) first.
- **Automatic database updates.** `.github/workflows/supabase-migrations.yml` applies new
  migrations when they reach `main`. To use it, add a repository secret `SUPABASE_DB_URL` (your
  project's Session pooler connection string, password percent-encoded) and delete the
  `migration repair` command from `supabase/deploy-migrations.sh` first. Otherwise, run
  `npx supabase db push` yourself after pulling updates.
- **No internet at the laser.** Set `"job_source": {"type": "folder", "folder": "D:\\LaserJobs"}`:
  people use the editor's **Download** button and copy the job file to that folder (a USB stick or
  shared drive). The web queue, approval and live status need the Supabase connection.
- **Both.** With the web queue, `"watch_folder": "\\\\server\\share\\LaserJobs"` also lists job
  files from a shared drive folder on the kiosk.
- **A USB Start button.** Program an arcade button to send F13 and set
  `"kiosk": {"start_keys": ["F13"]}`.

## Getting updates

Pull from this repo into your fork (GitHub's **Sync fork** button), then:

1. If `supabase/migrations/` has new files, run `npx supabase db push` (or let the workflow do it).
2. The website redeploys from your `main` branch.
3. On the laser PC: `git pull` in `C:\GreenhillLaser`, run `agent\scripts\windows\install.bat`
   again, and restart the agent.

Problems or improvements: open an issue on this repo or post in the Lasersaur forum.
