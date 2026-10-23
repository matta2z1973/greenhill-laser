# Architecture

Greenhill Laser replaces the 2010s-era driveboardapp UI for the school's Lasersaur with a
Glowforge-style web app. The Driveboard controller and its firmware are **unchanged**.

```
 student laptop / any browser                        dedicated PC at the laser
┌──────────────────────────┐                      ┌───────────────────────────────┐
│ web/  (Next.js, Vercel)  │                      │ agent/  (Python 3)            │
│  - sign in (@greenhill)  │   Supabase           │  - pulls queued jobs          │
│  - import / place / edit │ ◄──────────────────► │  - compiles job → machine cmds│
│  - operations + presets  │   auth, Postgres,    │  - drives Driveboard over USB │
│  - queue job, watch      │   storage, realtime  │  - reports live status        │
└──────────────────────────┘   (agent connects    │  - localhost kiosk page:      │
                                outbound only)    │    Start / Stop + USB button  │
                                                  └──────────────┬────────────────┘
                                                                 │ USB serial 57600
                                                        Driveboard + firmware (as-is)
```

## Safety rule

A cut can only **start** at the machine: the physical USB button or the Start button on the
kiosk page, which the agent serves on `127.0.0.1` only. Remote users can design, queue, watch
and stop — never start. Door / chiller interlocks stay in firmware.

## Responsibilities

| Concern                                   | Where                    |
|-------------------------------------------|--------------------------|
| File import (SVG, DXF, PNG, JPG; AI/PDF later) | web, in the browser |
| Placement, rotate, scale, operations, presets  | web                 |
| Job format (`docs/job-format.md`)          | contract between both    |
| Fill scanlines, image raster, path order   | agent (`compiler`)       |
| Serial protocol to firmware                | agent (`driver`)         |
| Users, designs, queue, presets, status     | Supabase                 |

## Layout

- `agent/` — Python 3 machine agent. See `agent/README.md`.
- `web/` — Next.js + TypeScript web app. See `web/README.md`.
- `supabase/migrations/` — database schema and row-level security.
- `docs/` — this file and the job format.
