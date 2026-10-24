# Greenhill Laser machine agent

Runs on the PC next to the Lasersaur. It picks up queued jobs (`greenhill-job` v1, see
[`docs/job-format.md`](../docs/job-format.md)), compiles them into Driveboard commands,
streams them over USB serial and serves the **kiosk page**, the only place a job can be
started.

The Driveboard firmware and its serial protocol are unchanged from driveboardapp; this is a
Python 3 port of the host side, checked byte-for-byte against the old code (see
[`tests/golden/README.md`](tests/golden/README.md)).

## Setup (Windows)

```powershell
cd agent
py -3 -m venv .venv
.venv\Scripts\python -m pip install -e ".[test]"
.venv\Scripts\python -m pytest
```

Requires Python 3.12+ (tested on 3.14). Dependencies are pinned in `pyproject.toml`.

## Configure

Settings live in `profiles/lasersaur.json` (committed defaults, matching the old
`config.py`). Per-PC settings go in **`profile.local.json`** next to this README. It is
git-ignored and layered on top of the defaults; start from `profile.local.example.json`:

```json
{ "serial_port": "COM3", "job_source": { "folder": "D:\\LaserJobs" } }
```

| Setting | Default | Notes |
|---------|---------|-------|
| `serial_port` | `""` | `""` = auto-detect (looks for the firmware's hello). Find it with `list-ports`. |
| `baudrate` | 57600 | Must match the firmware. |
| `bed_width`, `bed_height` | 1220, 610 | mm. Jobs with geometry outside are rejected. |
| `seekrate` | 6000 | mm/min for travel moves. |
| `pxsize` | 0.4 | mm, used for the pixel-width header of vector passes. |
| `fill_leadin` / `raster_leadin` | 10 / 20 | mm run-up so the head is at speed when the laser fires. |
| `raster_bidir_offset_mm` | 0 | Shifts right-to-left rows (image and fill) in x, + = right. See below. |
| `kiosk.port` | 8765 | Kiosk is always on 127.0.0.1. |
| `kiosk.start_keys` | `["Space", "F13"]` | `KeyboardEvent.code` values that press Start. |
| `job_source.type` | `folder` | `folder` (a USB stick / shared-drive folder) or `supabase` (the web app's queue). |
| `job_source.folder` | `jobs` | Folder of `*.json` jobs. Relative paths are relative to `agent/`. |
| `job_source.supabase_url`, `supabase_anon_key`, `machine_email`, `machine_password` | — | Web queue connection. **Only in `profile.local.json`**, never committed. The machine account is a normal sign-in whose role a teacher sets to `machine`. |

### Web queue (`job_source.type = "supabase"`)

The agent signs in as the machine account and connects outbound only. It claims the oldest
queued job atomically, downloads it, and publishes live progress and machine status. People
on the web can **cancel** a waiting job (it is dropped from the kiosk, and Start re-checks just
before running) or **stop** a running one; they can never start one. If the internet drops,
running jobs carry on and finish normally; queue updates are retried on the next poll.

### Calibrating `raster_bidir_offset_mm`

Engrave an image of thin vertical lines. If the lines on alternate rows look doubled, measure
how far right-to-left rows sit from left-to-right ones and set the offset to cancel it (if R→L
rows land 0.1 mm left, use `0.1`). The firmware itself adds a fixed lag of 1–2 motor steps
(about 0.02–0.045 mm) per direction, so expect a small non-zero value.

## Run

```powershell
.venv\Scripts\python -m greenhill_agent run              # real machine
.venv\Scripts\python -m greenhill_agent run --simulate   # no laser: built-in firmware simulator
.venv\Scripts\python -m greenhill_agent run --port COM3  # override the port for one run
```

Open <http://127.0.0.1:8765/> in a full-screen browser on the laser PC (e.g.
`msedge --kiosk http://127.0.0.1:8765/ --edge-kiosk-type=fullscreen`). The page shows machine
status, the loaded job (passes, estimated time, area) and the queue, with big **Start / Pause
/ Stop** buttons and a small **Home**.

- **Jobs tab:** queued jobs are tiles in queue order. Drag the one you want into the green
  box (or start with `--auto-load` to load the oldest automatically); START lights up when the
  job and machine are ready. Drag a tile up or down to change the order (it moves the job's
  place in line, not its "sent at" time). Hover a thumbnail for a big preview. Swipe a tile left to delete it
  (queue or archive; never a running job). Finished jobs move to the archive, filterable by
  last day, 2 days, week, month or a date; drag an archived job back into the queue (end of
  the line) or straight into the green box to run it again. Each job shows who sent it (name, or email if the
  profile has no name). Loading only compiles; it never moves the machine.
- **Start** works only when a job is loaded, the machine is connected, idle and ready, the
  door is closed, the chiller is on and there is no error. After a Stop it clears the stop
  state by itself. After a limit or firmware error you need **Home** first.
- **USB arcade button:** configure it to send one of `start_keys` (F13 is ideal because no
  normal keyboard has it). The kiosk page must have focus. Key repeat is ignored and presses
  are debounced.
- **Move head tab:** the loaded job is drawn where it will cut (Hide cut / Show cut). Click the bed map to send the head there, or jog with the arrow pad / arrow
  keys (1, 10 or 50 mm). Moves run at `seekrate` with the laser at 0 %, are clamped to the bed,
  and are refused while a job runs or after a limit/firmware error until **Home**. **Job** goes
  to the loaded job's top-left corner. As in the old app, moves are allowed with the lid open.
  This is kiosk-only; the web app has no motion controls.
- **Stop** (at the kiosk, or requested from the web) puts the job back in the queue at its old
  place, with a note like "Stopped at the laser at 43%" (the percentage is how much was sent to the
  firmware, so it's left out once everything was sent). Limit-switch and firmware errors still
  mark it failed.
- **Pause** stops sending new commands, but whatever the firmware has already buffered still
  runs (same as the old app), so pausing takes a moment. **Stop** halts straight away.
- Finished jobs move to `<folder>/done/`. Failed ones go to `<folder>/failed/` with a
  `.error.txt` giving the reason.

### Other commands

```powershell
.venv\Scripts\python -m greenhill_agent compile job.json --dry-run   # validate + summary
.venv\Scripts\python -m greenhill_agent compile job.json -o job.bin  # also write the byte stream
.venv\Scripts\python -m greenhill_agent list-ports
```

`--dry-run` prints the passes, laser-on and travel distance, an estimated time (ignores
acceleration, so real runs take longer), laser and motion bounds, and any warnings.

## Code map

| Module | What it does |
|--------|--------------|
| `ops.py` | Machine-neutral operations (move, raster move + data, feedrate, intensity, air). |
| `compiler/` | `validate.py` (readable errors), `compile.py` (port of `job_laser`), `pathopt.py` (ported kd-tree path ordering), `fill.py` (scanlines), `raster.py` (image decode/resize), `stats.py` (estimates). |
| `machine.py` | `Machine` interface and `MachineStatus` (incl. `start_blockers()`). A GRBL driver would implement this plus its own op encoder. |
| `driveboard/protocol.py` | Byte constants, 4-byte number encoding, status-frame parser. |
| `driveboard/encoder.py` | ops → Driveboard bytes. |
| `driveboard/driver.py` | Serial loop: flow control against the firmware's 256-byte buffer, doubled bytes, status polling, pause/stop/resume, homing. |
| `driveboard/simulator.py` | In-memory firmware for tests and `--simulate`. |
| `transport.py` | pyserial wrapper behind a small interface, so tests never open a port. |
| `jobsource.py` | `JobSource` interface, `LocalFolderJobSource`, `SupabaseJobSource` (web queue). |
| `agent.py` | Loads, starts and monitors jobs, and reports progress. |
| `kiosk.py`, `kiosk.html` | FastAPI app and page. Loopback only, needs the kiosk header (blocks cross-site POSTs) and a loopback Host (blocks DNS rebinding). |

## Changes from the old driveboardapp

- **Bidirectional image raster fixed:** right-to-left rows send the same `px_w - 2` pixels the
  firmware burns on left-to-right rows, reversed. The old patch reversed the whole row and
  shifted those rows one `pxsize` left. Tested by simulating firmware pixel placement.
- Fills are generated here (not in the browser): bidirectional, even-odd with half-open edge
  rules (no parity loss at vertices), merged across shapes, long gaps split into separate
  sweeps.
- Images: any `data:image/...` type (the old code assumed a PNG prefix length). Alpha is
  composited on white *before* resizing. All-white rows are skipped.
- Intensity is sent as the whole number the firmware actually uses (it truncates to 0–255).
  This is identical to the old bytes for whole-percent powers.
- A job counts as finished only after two "ready" status frames once all bytes are sent, so
  one stale frame can't end it early.
- Not ported: connect-segments/simplify from the old importer (the web app hands over final
  geometry), mill mode, aux assist, firmware flashing.
