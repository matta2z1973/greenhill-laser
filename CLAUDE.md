# CLAUDE.md

Guidance for AI agents working in this repo. Read `docs/architecture.md` and
`docs/job-format.md` before changing anything that crosses the web/agent boundary.

## What this is

Control software for a Lasersaur CO2 laser cutter at a high school. Users are students and
teachers, many of them beginners: favor clear, friendly UI and readable error messages.

## Safety rules (never weaken these)

- A cut may only **start** from the machine: the kiosk page the agent serves on 127.0.0.1 or
  the USB button at the PC. Never add a remote start path (web, API, database field, realtime).
- Remote users may design, queue, watch, cancel queued jobs and request Stop.
- Door/chiller interlocks live in firmware; the agent must surface them, never bypass them.
- The agent rejects any job geometry outside the bed.

## Layout and commands

- `web/` — Next.js + TypeScript. `npm run dev`, `npm test` (vitest), `npm run lint`, `npm run build`.
- `agent/` — Python 3 package `greenhill_agent`. Venv at `agent/.venv`. `pytest`.
  Golden tests compare serial output with the old Python 2.7 driveboardapp.
- `supabase/` — migrations in `migrations/` (never edit an applied migration; add a new one).
  `npm test` runs RLS tests in an in-memory Postgres. Pushing to `main` applies new migrations
  to the hosted database (`.github/workflows/supabase-migrations.yml`, secret `SUPABASE_DB_URL`).

## Conventions

- Units are millimetres, speeds mm/min, power percent. Bed origin top-left, y down.
- The job format is a versioned contract; change `docs/job-format.md` and both sides together,
  and bump `version` for breaking changes.
- The Driveboard firmware and its serial protocol are fixed; don't change byte-level behavior
  without a golden-test update and a test on the real machine.
- Concise comments that explain *why*. Type hints in Python; strict TypeScript.
- Run the relevant tests before calling a change done.
