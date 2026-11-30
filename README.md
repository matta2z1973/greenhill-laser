# Greenhill Laser

New control software for the **Lasersaur** CO2 laser cutter: a Glowforge-style web editor plus a
touch-screen kiosk at the machine. Built at Greenhill School for a shared school makerspace,
where most users are students cutting their first job.

It replaces the [driveboardapp](https://github.com/nortd/driveboardapp) UI. **Your Driveboard and
its firmware stay as they are**: the agent speaks the same serial protocol, and its output is
checked byte-for-byte against the original driveboardapp code.

![The web editor: six gear name tags placed on the bed, with steps for raster, score and cut](docs/images/editor.jpg)

## What it does

**In any browser (the web app)**

- Sign in with an emailed 6-digit code: no passwords, no installs.
- Import SVG, DXF, Illustrator (`.ai`), PDF, PNG and JPG, or draw shapes and text. Place, rotate,
  scale, group, offset and combine shapes on a to-scale drawing of the bed.
- Each colour becomes a step: **Cut**, **Score**, **Raster** (fill shapes or engrave photos), or
  **Ignore**. Pick a material and the speed and power fill in from teacher-set presets.
- **Preview** shows the order the laser works in, the travel moves, and an estimated time.
- **Queue job** sends it to the laser. A live queue page shows the machine's status and progress.
- Teachers get material presets, roles, an optional "approve before cutting" switch, and a job log.

![Preview: numbered steps, dashed travel moves and an estimated time of 25 minutes](docs/images/editor-preview.jpg)

**At the machine (the kiosk)**

- A full-screen page on the PC next to the laser: drag a job into the green box, check it, press
  **START**. Big **Pause** and **Stop** buttons.
- **A cut can only start at the machine.** Nobody can start the laser from the web.
- Jobs that stick out of the bed are moved to fit (with a message), or refused if too big.
  **Trace boundary** runs the head around the job with the laser off.
- Opening the lid or losing the chiller mid-cut pauses the job with a clear message; it never
  resumes by itself. Interlocks stay in the firmware.
- **Move head** tab: jog, click the bed map to move there, limit-switch test lights, and
  **Initialize bed** to measure the real bed size from the limit switches.

![The kiosk with a job loaded and the green START button lit](docs/images/kiosk-loaded.jpg)

![Move head tab during a cut: the job drawn on the bed map with the head's position](docs/images/kiosk-move-head.jpg)

## Documentation

| Read this | If you want to |
|---|---|
| [User guide](docs/user-guide.md) | Use it: design and queue a job, run it at the laser, teacher tools |
| [Set up your own](docs/set-up-your-own.md) | Run it for your own Lasersaur: database, website, laser PC |
| [Laser PC setup](docs/laser-pc-setup.md) | Install the agent and kiosk on the Windows PC at the laser, first test cuts |
| [Firmware](docs/firmware.md) | The optional firmware update (limit-switch back-off, Stop fixes) and how to restore the original |
| [Architecture](docs/architecture.md), [job format](docs/job-format.md) | Understand or change the code |

## Try it without a laser

The agent has a built-in firmware simulator, so you can run the kiosk on any computer
(Windows, macOS or Linux, Python 3.12+):

```bash
cd agent
python -m venv .venv
.venv/bin/pip install -e ".[test]"        # Windows: .venv\Scripts\pip ...
.venv/bin/python -m greenhill_agent run --simulate
```

Open <http://127.0.0.1:8765/>. With the default settings it takes jobs from `agent/jobs/`;
copy [`docs/contract/editor-job.json`](docs/contract/editor-job.json) there to have one to load.
Check a job file without running it: `python -m greenhill_agent compile job.json --dry-run`.

## What's in the repo

| Folder      | What it is |
|-------------|------------|
| `web/`      | Next.js + TypeScript web app: sign-in, design editor, queue, teacher pages |
| `agent/`    | Python 3 machine agent on the laser PC: compiles jobs, drives the Driveboard over USB, serves the kiosk |
| `supabase/` | Database schema, row-level security rules and their tests (Supabase: auth, Postgres, storage, realtime) |
| `firmware/` | The Driveboard firmware: upstream driveboardapp firmware plus two small, optional fixes |
| `docs/`     | Guides, architecture and the job format |

Each folder's README has the developer details (commands, settings, code map).

## Deploying (Greenhill's setup)

Pushing to `main` deploys the cloud side: Vercel rebuilds the web app, and a GitHub Action applies
new files in `supabase/migrations/` to the Supabase database after the security tests pass. The
laser PC is updated by hand: `git pull` and restart the agent. Other schools: see
[Set up your own](docs/set-up-your-own.md).

## License and credits

GPL-3.0-or-later, see [LICENSE](LICENSE). The firmware in `firmware/src/` and the agent's job
compiler are derived from [driveboardapp](https://github.com/nortd/driveboardapp) by Stefan
Hechenberger and Nortd Labs, which builds on grbl by Simen Svale Skogsrud and Sungeun K. Jeon.
Thank you to the Lasersaur community.

Questions and bug reports: open an issue on this repo or post in the Lasersaur forum.
