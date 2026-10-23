# Golden tests: new agent vs. old driveboardapp

These fixtures prove the Python 3 port sends the Driveboard the same bytes the old
Python 2.7 driveboardapp did.

| File | What it is |
|------|------------|
| `cases/*.json` | greenhill-job inputs (written by `make_cases.py`, Python 3) |
| `expected/*.bin` | bytes the **old** `driveboard.job_laser()` queued for the equivalent `.dba` job (written by `make_golden.py`, Python 2.7) |
| `make_golden.py` | imports the old `backend/driveboard.py` read-only, swaps `SerialLoop` for a capture stub (no serial port), runs the old `pathoptimizer.sort_by_seektime` + `job_laser`, saves `tx_buffer` |
| `../test_golden.py` | compiles each case with the new agent and compares |

## What is compared

- **Byte-identical:** everything outside raster pixel data: air assist on/off, pass headers
  (intensity 0, pixel width, absolute mode), feedrate/intensity params, every move with its
  4-byte coordinates, path order and reversal from the ported kd-tree optimiser (including an
  equal-distance tie), `repeat`, and the return-to-origin epilogue. Cases without R→L raster
  rows (`cut_square`, `paths_multi`, `no_air_repeat`, `image_one_row`) must match in full.
- **Left-to-right raster rows:** byte-identical pixel data.
- **Right-to-left raster rows:** must equal `reversed(row[0:px_w-2])`, the pixels the
  firmware actually burns, recovered from the old block. This holds whether or not the old
  code on disk has the R→L fix, since the old block reversed always starts at `row[0]`.
  Where those pixels land is tested in `../test_raster_placement.py`.
- **Not compared:** `engrave-fill`. It is generated differently by design (bidirectional,
  half-open even-odd, centred scanlines; see `greenhill_agent/compiler/fill.py`).

Constraints on cases (see the docstring in `make_cases.py`): integer `power`, image sizes that
divide exactly by `pxsize` in float math, grayscale PNGs already at raster-grid size (Pillow 6
and 13 differ in RGB→L rounding and resampling), image passes last.

## Regenerating

```powershell
cd agent
.venv\Scripts\python tests\golden\make_cases.py          # only if cases changed
C:\Python27\python.exe -B tests\golden\make_golden.py    # -B: no .pyc in the old repo
$env:GREENHILL_CHECK_OLD = "1"; .venv\Scripts\python -m pytest tests\test_golden.py
```

`make_golden.py --old <path>` points at a different copy of driveboardapp. With
`GREENHILL_CHECK_OLD=1` the suite regenerates the fixtures into a temp folder and checks they
match the committed ones.
