"""Golden regression: the port must emit the same bytes as the old driveboardapp.

expected/<case>.bin was produced by tests/golden/make_golden.py running the OLD
Python 2.7 `driveboard.job_laser()` (SerialLoop replaced by a capture stub) on the
.dba equivalent of tests/golden/cases/<case>.json. See tests/golden/README.md.

What is compared:
- Everything outside raster data blocks: byte-for-byte (air assist, pass headers,
  feedrate/intensity/pixel-width params, every move and raster move incl. their
  x/y/z encoding, path order chosen by the ported kd-tree optimiser, repeats, the
  return-to-origin epilogue).
- Raster data of left-to-right rows: byte-for-byte (full row, as the old code).
- Raster data of right-to-left rows: the new block must be exactly
  reversed(row[0:px_w-2]), recovered from the old block. Reversed old blocks always
  start at row[0], so this holds whether the old code on disk has the R->L fix
  (it reverses row[0:px_w-2]) or not (row[0:px_w]); the pixel *placement* of
  that subset is tested in test_raster_placement.py.
Fill passes are not compared here: they are generated differently by design
(tests in test_compiler.py).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from greenhill_agent.compiler import compile_job
from greenhill_agent.driveboard.encoder import encode
from greenhill_agent.driveboard.protocol import describe_tx
from greenhill_agent.profile import MachineProfile

from fwsim import parse

GOLDEN = Path(__file__).parent / "golden"
CASES = sorted(p.stem for p in (GOLDEN / "cases").glob("*.json"))
PY27 = Path(r"C:\Python27\python.exe")


def compile_case(name: str) -> bytes:
    job = json.loads((GOLDEN / "cases" / f"{name}.json").read_text(encoding="utf-8"))
    # MachineProfile() defaults == driveboardapp config.py defaults; never use the
    # local override here
    return encode(compile_job(job, MachineProfile()).ops)


def split_raster(data: bytes) -> tuple[bytes, list[bytes]]:
    """(stream with raster blocks emptied, [raster blocks]) for separate comparison."""
    spans = parse(data).data_spans
    skeleton = bytearray()
    blocks = []
    last = 0
    for a, b in spans:
        skeleton += data[last:a]
        blocks.append(bytes(data[a:b]))
        last = b
    skeleton += data[last:]
    return bytes(skeleton), blocks


def readable_diff(old: bytes, new: bytes) -> str:
    a, b = describe_tx(old), describe_tx(new)
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            return f"first difference at token {i}: old {x} / new {y}\ncontext old: {a[max(0, i - 5):i + 3]}"
    return f"token count differs: old {len(a)} / new {len(b)}"


@pytest.mark.parametrize("name", CASES)
def test_matches_old_driveboardapp(name: str) -> None:
    old = (GOLDEN / "expected" / f"{name}.bin").read_bytes()
    new = compile_case(name)
    old_skel, old_blocks = split_raster(old)
    new_skel, new_blocks = split_raster(new)
    assert new_skel == old_skel, readable_diff(old_skel, new_skel)
    assert len(new_blocks) == len(old_blocks)

    rasters = parse(new).rasters
    assert len(rasters) == len(new_blocks)
    row_width = None
    for line, old_b, new_b in zip(rasters, old_blocks, new_blocks):
        if line.direction > 0:
            assert new_b == old_b
            row_width = len(new_b)
        else:
            assert row_width is not None, "an R->L row always follows an L->R row"
            used = row_width - 2  # pixels the firmware consumes per row
            assert len(new_b) == used
            old_row_prefix = old_b[::-1]  # == row[0:len(old_b)]
            assert new_b == old_row_prefix[:used][::-1]

    if name.startswith("image"):
        assert rasters, "image cases must contain raster rows"
    if name == "image_bidir":
        assert any(r.direction < 0 for r in rasters)


def test_vector_cases_are_fully_byte_identical() -> None:
    """No raster at all -> the whole stream must match, not just the skeleton."""
    for name in ("cut_square", "paths_multi", "no_air_repeat", "image_one_row"):
        old = (GOLDEN / "expected" / f"{name}.bin").read_bytes()
        assert compile_case(name) == old, f"{name}: {readable_diff(old, compile_case(name))}"


@pytest.mark.skipif(os.environ.get("GREENHILL_CHECK_OLD") != "1",
                    reason="set GREENHILL_CHECK_OLD=1 to regenerate fixtures from the old code")
def test_fixtures_reproducible_from_old_code(tmp_path: Path) -> None:
    """Regenerate expected/*.bin with Python 2.7 + old repo and compare (opt-in)."""
    if not PY27.exists():
        pytest.skip("Python 2.7 not installed")
    out = tmp_path / "expected"
    subprocess.run([str(PY27), "-B", str(GOLDEN / "make_golden.py"), "--out", str(out)],
                   check=True, capture_output=True)
    for name in CASES:
        assert (out / f"{name}.bin").read_bytes() == (GOLDEN / "expected" / f"{name}.bin").read_bytes(), name
    shutil.rmtree(out)
