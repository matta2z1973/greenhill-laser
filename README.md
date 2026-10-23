# Greenhill Laser

A Glowforge-style web app for Greenhill School's Lasersaur laser cutter. Students sign in with
their @greenhill.org email from any browser, place and edit designs on a to-scale bed, pick a
material, and queue the job. The cut starts only when someone presses Start at the machine.

Replaces the original [driveboardapp](https://github.com/nortd/driveboardapp) UI. The
Lasersaur's Driveboard controller and firmware are unchanged.

| Folder      | What it is                                                         |
|-------------|--------------------------------------------------------------------|
| `web/`      | Next.js web app: sign-in, design editor, queue. Hosted on Vercel.  |
| `agent/`    | Python 3 machine agent on the laser PC: runs jobs on the Driveboard |
| `supabase/` | Database schema, security rules and their tests                     |
| `docs/`     | [Architecture](docs/architecture.md) and the [job format](docs/job-format.md) |

See each folder's README to run it.

## Status

Work log and roadmap: `GREENHILL_TODO.md` in the old driveboardapp folder
(`OneDrive - Greenhill School\Documents\Python Projects\Lasersaur\driveboardapp-master\`).
