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
| `bed_width`, `bed_height` | 1220, 610 | mm. The nominal bed, used until **Initialize bed** has measured the real one (see below). |
| `seekrate` | 6000 | mm/min for travel moves. |
| `pxsize` | 0.4 | mm, used for the pixel-width header of vector passes. |
| `fill_leadin` / `raster_leadin` | 10 / 20 | mm run-up so the head is at speed when the laser fires. |
| `raster_bidir_offset_mm` | 0 | Shifts right-to-left rows (image and fill) in x, + = right. See below. |
| `raster_bidir_offset_y_mm` | 0 | The same for vertical rasters: shifts bottom-to-top lines in y, + = down. |
| `x_steps_per_mm`, `y_steps_per_mm` | 88.889, 90.909 | Firmware steps/mm (`config.driveboard*.h`), for vertical image rasters (below). |
| `bed_init_fast_fraction`, `bed_init_creep_fraction` | 0.9, 0.05 | Initialize bed: travel at seekrate to 90 % of the bed, then creep at 5 % of seekrate (300 mm/min) to the switch. |
| `bed_init_overrun_mm`, `bed_margin_mm` | 20, 2 | How far past the nominal bed to creep looking for X2/Y2 (was 100: kept small so a failed switch stops close to the edge); how much to keep clear of them. |
| `kiosk.browser_profile_dir` | `kiosk-browser` | The kiosk's own Edge profile (relative to `agent/`); ✕ Close ends only that Edge. |
| `web_url` | `https://greenhill-laser.vercel.app` | The web app, framed by the **Edit** tab. |
| `firmware_pin` | unset | Teacher PIN for the kiosk's firmware update and for **Approve** on the kiosk. **Only in `profile.local.json`.** Unset = firmware updates and kiosk approval disabled. |
| `kiosk.port` | 8765 | Kiosk is always on 127.0.0.1. |
| `kiosk.start_keys` | `[]` | `KeyboardEvent.code` values that press Start. Off by default: Start is the on-screen button only. Set `["F13"]` for a USB arcade button. |
| `job_source.type` | `folder` | `folder` (a USB stick / shared-drive folder) or `supabase` (the web app's queue). |
| `job_source.folder` | `jobs` | Folder of `*.json` jobs. Relative paths are relative to `agent/`. |
| `job_source.supabase_url`, `supabase_anon_key`, `machine_email`, `machine_password` | — | Web queue connection. **Only in `profile.local.json`**, never committed. The machine account is a normal sign-in whose role a teacher sets to `machine`. |
| `job_source.watch_folder` | unset (off) | With `type: supabase`: also show the greenhill-job files in this folder (e.g. `S:\LaserJobs` or `\\server\share\LaserJobs`) in the kiosk queue. See *Shared drive folder* below. |

### Web queue (`job_source.type = "supabase"`)

The agent signs in as the machine account and connects outbound only. It claims the oldest
queued job atomically, downloads it, and publishes live progress and machine status. People
on the web can **cancel** a waiting job (it is dropped from the kiosk, and Start re-checks just
before running) or **stop** a running one; they can never start one. If the internet drops,
running jobs carry on and finish normally; queue updates are retried on the next poll.

### Shared drive folder (`job_source.watch_folder`)

With the web queue, the agent can also watch a folder on the school's shared drive. People save
a job with the editor's **Download** button (`<name>.greenhill-job.json`) and copy it there; it
shows up in the kiosk queue with a **Shared drive** tag, merged with web jobs by time (the file's
modified time, which Explorer keeps when copying). Like every job it only runs after **Start**
at the kiosk, through the same checks.

```json
{ "job_source": { "type": "supabase", "watch_folder": "S:\\LaserJobs" } }
```

- Only `*.json` files that are greenhill-job documents are listed. Anything else is ignored
  (logged once). A file is only listed once it has been unchanged for 2 s, so a copy still in
  progress is never loaded half-written.
- Folder jobs can't be opened in the web editor (no **Edit** button); dragging them in the queue
  changes the file's modified time, as with a `folder` queue.
- Finished jobs move to `done/`, failed ones to `failed/` (with `.error.txt`). If the folder is
  read-only they stay where they are but are hidden from the queue until the agent restarts.
- The folder is listed in the background and every file operation gives up after 5 s, so a slow
  or disconnected drive never holds up the machine. The kiosk then says *Shared drive folder not
  reachable* and the web queue carries on; jobs reappear when the drive comes back.
- When the agent runs as a scheduled task or service, a mapped drive letter may not exist for
  that account: use the UNC path (`\\server\share\LaserJobs`) instead.

**Teacher approval.** When a teacher turns on "Require teacher approval" (website, Teacher
area → Laser), students' jobs show **Needs teacher approval** on the kiosk and are skipped by
auto-load; Load and Start refuse them with that message. Start re-checks approval just before
running (like cancel), and a job whose approval is taken back while it waits loaded goes back
in line. A teacher approves on the website, or on the kiosk with **✓ Approve** and the teacher
PIN (`firmware_pin`, checked by the agent with the same lockout as firmware updates, never
logged). Without a PIN, kiosk approval is unavailable and says so. Approving never starts a
cut: Start is still pressed at the machine. Folder jobs never need approval.

### Initialize bed (measured bed size)

The firmware has no soft limits; the nominal 1220 × 610 mm is only roughly where the far
limit switches are. **Initialize bed** (Move head tab, with a confirm) homes, then travels at
seekrate to `bed_init_fast_fraction` (90 %) of the nominal size and slows straight into a
creep at `bed_init_creep_fraction` × seekrate (both moves in one run, so the planner
decelerates into the creep instead of stopping) until the far switch trips, at most
`bed_init_overrun_mm` (20 mm) past the nominal edge, and reads the position. Then:

- **Firmware 26.00 (direction-aware limits):** X and Y together, diagonally toward the
  front-right corner. The first switch to trip stops the head; it steps back off it (keeping
  the position) and creeps the other axis alone to its switch. Then it homes once.
- **Firmware 18.07:** a pressed switch blocks all motion and only homing gets off it, so it
  does X, homes, does Y, homes.

At start the agent puts jobs it left `loaded`, `running` or `paused` (closed or crashed
mid-job) back in the queue in their old place; running ones get a note to check the
material. `--simulate` skips this, since it shares the live queue with the laser PC.

The lid may be open: the laser is at 0 throughout, and the firmware only gates the laser (not
motion) on the lid. Stop aborts. Failures show as a red banner, not just a message. There is
no hand check of the switches any more (removed at the teacher's request once all switches
were fixed), so test each switch with the Move head lights first and, before the first
Initialize bed, push the carriage by hand (motors off) to each far end and check it clicks the
X2 and Y2 switches before it touches the frame. The creep is 5 % of seekrate (300 mm/min) so a
missed switch is a gentle bump within the 20 mm overrun.

Everything the machine does is logged one line per event in `logs/agent.log`: kiosk actions
(never the PIN), Initialize bed phases with target and feedrate, limit switches
pressed/released and firmware stops with the head position, connect/disconnect with port and
firmware version, and job load/start/finish/fail. Per-request web-queue logging (`httpx`) is
off. The travel minus
`bed_margin_mm` is saved in **`calibration.local.json`** (git-ignored; `--simulate` uses
`calibration.simulated.local.json`) and sent to the web app (`machines.bed_width_mm` etc.).
From then on it is the bed everywhere: validation, the fit check, jog/move clamping (soft
limits, so the switches are rarely hit) and the bed map. The kiosk shows the size and date.
If a switch trips during the fast part, the bed is smaller than the settings say: the kiosk
says so, the head is recovered, and nothing is saved. If the carriage doesn't press a switch
within the overrun, it stops there and says so.

**Limit-switch lights** (Move head tab): left X1, right X2, back Y1, front Y2 (home is the
back-left corner), lit while the firmware reports the switch pressed. Press a switch by hand
to test it: if its light doesn't come on, the laser can't stop there. After a limit stop the
tripped switch stays lit until the stop is cleared (the firmware reports the stop reason
instead of the switch).

### Fit check, Trace boundary

When a job is loaded, its laser bounds (lines, fills, image rectangles; not lead-ins) are
checked against the bed. If it sticks out but would fit, the whole job is shifted by the
smallest amount, the kiosk explains it ("This job went 12 mm past the right edge, so it was
moved 12 mm left to fit. It's OK to cut, but please fix the file."), and Start stays blocked
until a **Trace boundary** has run. Too big for the bed: Start is blocked with a plain
message (use the **Edit** tab). Raster lead-ins outside the bed are clamped, as before.

**Trace boundary** (under Unload) moves the head around the job's laser bounds at seekrate
with intensity 0 on every move, like the old app's boundary button. It needs the machine
homed since it connected, no error, and nothing running.

### Limit switches

A limit hit during a jog/move/trace (or while idle) shows which switch ("Hit the right-hand X
limit") and recovers automatically: clear the stop, then home, because today's firmware stops
on any pressed switch whatever the direction, and only its homing cycle can move off one. A
switch already pressed when the agent connects is never moved automatically: the kiosk shows
**Recover from limit switch**. During a job the job fails (as before) with the same message
and the one-tap Recover button. Recovery is `Machine.recover_from_limit()`: once the firmware
gets direction-aware limits (planned; it must report version ≥ 26.00,
`BACKOFF_MIN_FIRMWARE` in `driveboard/driver.py`), it instead steps 1 mm at a time away from
the switch until it releases and keeps the position. Firmware 26.00 in `agent/firmware/` does
exactly that (see `docs/firmware.md`). The simulator models both
(`SimulatedDriveboard(direction_aware_limits=True, version=26.0)`).

### Firmware update

The Move head tab has a **Firmware** panel: the version on the board, the shipped versions
from `firmware/manifest.json` ("26.00: limit back-off", "18.07: original (restore)"), a PIN
box and **Update firmware** (with a confirm). It needs `firmware_pin` set; the agent checks
the PIN (5 wrong tries lock it for 5 minutes), every file's sha256, and that nothing is
moving. Then it closes the serial port, runs the bundled avrdude (output shown live),
reconnects and checks the reported version. CLI: `python -m greenhill_agent firmware list`
and `... firmware flash 26.00 --port COM3`. See [`docs/firmware.md`](../docs/firmware.md).

### Edit tab (web queue only)

The kiosk's third tab, **Edit**, frames the website editor (`{web_url}/kiosk-edit?job=<id>`):
step tiles with colour, speed, power and passes, and the bed to move the cuts. It opens on
the loaded job, or on any queued job via **✎ Edit** on its tile. Nobody signs in: the
editor asks the kiosk by `postMessage`; the kiosk gets a session from `POST
/api/editor-session` (kiosk header required, tokens never logged), a **separate** password
sign-in of the machine account (refresh tokens are single-use, so it never shares the
agent's), and posts it only to the editor's origin. The website only lets
`http://127.0.0.1:8765` / `http://localhost:8765` frame `/kiosk-edit` (CSP
`frame-ancestors`); every other page and the kiosk itself refuse framing.

**Save changes** swaps the waiting job for the edited copy (`staff_replace_job`, same place
in line); the kiosk then loads the copy and reopens it in the tab. Edits are only on the
laser after Save changes. Unsaved changes put a dot on the tab, survive switching tabs, and
Start or editing another job asks first. The old `/?load=<id>` return still works. The
original becomes canceled ("Replaced by an edited copy")
and is dropped from the kiosk like any web cancel. Job notes (`jobs.note`, e.g. "Edited at
the laser") show on tiles and on the loaded job.

### Raster options

`engrave-fill` and `engrave-image` passes may set `direction` (`"horizontal"`, default, or
`"vertical"`) and `bidirectional` (`true`, default, or `false`); without them the output is
byte-identical to before. One-direction runs every line left→right (or top→bottom) with a
laser-off return. Vertical rasters run along y, stepping across x: images column by column,
fills with vertical scanlines, lead-ins along y clamped to the bed, and
`raster_bidir_offset_y_mm` for bottom-to-top lines. The firmware converts raster pixel width
to steps with the **X** steps/mm even on Y lines (`planner.c`), so vertical image passes send
pixel width × y/x. That value is rounded to the protocol's 0.001 mm, so the image is resampled
to the pixel length that really burns (within 0.6 % of `pxsize/2`), keeping its overall size.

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

Open <http://127.0.0.1:8765/> in a full-screen browser on the laser PC. The Desktop icon
(`scripts/windows/start-laser.bat`) does this: it starts the agent unless one is already
answering on the port, then opens Edge with its own profile
(`--user-data-dir="<agent>\kiosk-browser" --kiosk ... --edge-kiosk-type=fullscreen
--no-first-run`). The page is titled **Lasersaur** and shows machine status, the loaded job
(passes, estimated time, area) and the queue, with big **Start / Pause / Stop** buttons, a
small **Home** and **✕ Close**.

- **✕ Close** (with a confirm) closes the screen only. The agent keeps running and keeps taking
  jobs; the Desktop icon reopens it. The agent ends only the Edge processes started with that
  exact kiosk profile folder (found by command line, `taskkill /T` on that tree), never
  another Edge window. It is refused while a job is running, paused, or the head is moving, so
  the on-screen Stop is never taken away mid-cut. Keyboard fallback: **Alt+F4**. The Edit tab
  needs no website sign-in (see Edit tab above).

- **Jobs tab:** queued jobs are tiles in queue order. Drag the one you want into the green
  box (or start with `--auto-load` to load the oldest automatically); START lights up when the
  job and machine are ready. Drag a tile up or down to change the order (it moves the job's
  place in line, not its "sent at" time). Hover a thumbnail for a big preview. Swipe a tile left to delete it
  (queue or archive; never a running job). Finished jobs move to the archive, filterable by
  last day, 2 days, week, month or a date; drag an archived job back into the queue (end of
  the line) or straight into the green box to run it again. Each job shows who sent it (name, or email if the
  profile has no name). Loading only compiles; it never moves the machine.
- **Start** works only when a job is loaded, the machine is connected, idle and ready, the
  door is closed, the chiller is on and there is no error, and (for a job that was moved to
  fit) after a Trace boundary. After a Stop it clears the stop state by itself. After a
  limit switch use **Recover**, after a firmware error **Home**.
- **No keyboard Start by default:** Start is the on-screen button only. For a USB arcade
  button, program it to send F13 and set `"kiosk": {"start_keys": ["F13"]}` in
  `profile.local.json`. The kiosk page must have focus; key repeat is ignored and presses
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
- **Lid opened or chiller off during a cut:** the firmware turns the beam off but keeps
  moving. As soon as a status frame shows it, the agent pauses the job, logs it, shows a big
  red banner on the kiosk ("The lid was opened during the cut, so the laser turned off and the
  job is paused. Close the lid, then press Resume…") and reports `paused` plus the message to
  the web queue (the machine card shows it). Resume is refused while the lid is open or the
  chiller is off, and the agent never resumes by itself: a person presses Resume or Stop. The
  firmware's buffered moves still run beam-off before the head holds, so a short stretch is
  not cut. Backstop: a job that was interrupted and then finished without anyone pressing
  Resume after it (e.g. the rest was already in the controller's buffer) is marked **failed**
  ("…so part of it may not be cut. Check the piece."); one resumed at the kiosk and finished
  is **done**, with a yellow "check the piece" banner. Opening the lid while paused, once the
  head has stopped, doesn't count as an interruption. The interlocks themselves stay in firmware.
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
| `agent.py` | Loads, starts and monitors jobs, and reports progress; trace, Initialize bed, limit recovery. |
| `fit.py` | Fit check: shift a job that sticks out of the bed, or flag it as too big. |
| `calibration.py` | The measured bed (`calibration.local.json`). |
| `firmware.py` | Shipped firmware files (manifest, sha256 checks) and the avrdude command. |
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
