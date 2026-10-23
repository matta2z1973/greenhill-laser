"""Bidirectional raster: every pixel must land at the same x in both directions.

Builds an image whose pixels in a row all encode to distinct data bytes, compiles
it, interprets the resulting *bytes* with a firmware pixel simulation
(tests/fwsim.py) and compares where each column burns on L->R vs R->L rows.

Two models:
- ideal: pixel k burns [start + k*pw, start + (k+1)*pw) along the direction of
  travel. L->R and R->L must agree exactly.
- step-accurate (stepper.c): pixels fire on whole steps, starting at step 1, so
  each direction lags 1-2 steps (~0.02-0.045 mm) behind the ideal position. That
  bias is the firmware's, it is the same for every pixel, and it's part of what
  raster_bidir_offset_mm calibrates out. The old bug was a full pxsize (0.4 mm).
"""

from __future__ import annotations

import base64
import io

import pytest
from PIL import Image

from greenhill_agent import ops
from greenhill_agent.compiler import compile_job
from greenhill_agent.driveboard.encoder import encode
from greenhill_agent.profile import MachineProfile

from fwsim import X_STEPS_PER_MM, parse, pixel_centers

STEP = 1 / X_STEPS_PER_MM  # 0.01125 mm
COLS, ROWS = 40, 6


def column_image() -> str:
    # column c has gray 6*c -> data bytes distinct per column, identical per row
    img = Image.new("L", (COLS, ROWS))
    for y in range(ROWS):
        for x in range(COLS):
            img.putpixel((x, y), 6 * x)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def compile_image(offset: float = 0.0, pxsize: float = 0.4, x: float = 100.0) -> list[ops.Op]:
    job = {"format": "greenhill-job", "version": 1, "name": "cols", "passes": [
        {"type": "engrave-image", "speed": 3000, "power": 50, "pxsize": pxsize,
         "images": [{"data": column_image(), "x": x, "y": 50,
                     "width": COLS * pxsize / 2, "height": ROWS * pxsize}]}]}
    return compile_job(job, MachineProfile(raster_bidir_offset_mm=offset)).ops


def centers(op_list: list[ops.Op], ideal: bool) -> tuple[list[dict[int, float]], list[dict[int, float]]]:
    lines = parse(encode(op_list)).rasters
    ltr = [pixel_centers(r, ideal) for r in lines if r.direction > 0]
    rtl = [pixel_centers(r, ideal) for r in lines if r.direction < 0]
    assert len(ltr) == ROWS // 2 and len(rtl) == ROWS // 2
    return ltr, rtl


def max_shift(ref: dict[int, float], row: dict[int, float]) -> float:
    assert set(row) == set(ref), "both directions must burn the same columns"
    return max(abs(row[v] - ref[v]) for v in ref)


@pytest.mark.parametrize("pxsize", [0.4, 0.2, 0.1])
def test_ideal_model_ltr_and_rtl_place_each_pixel_at_same_x(pxsize: float) -> None:
    ltr, rtl = centers(compile_image(pxsize=pxsize), ideal=True)
    ref = ltr[0]
    assert len(ref) == COLS - 2  # raster move is 2 pixels shorter than the row
    for row in ltr + rtl:
        assert max_shift(ref, row) < 1e-6


@pytest.mark.parametrize("pxsize", [0.4, 0.2, 0.1])
def test_step_model_only_firmware_step_lag_remains(pxsize: float) -> None:
    ltr, rtl = centers(compile_image(pxsize=pxsize), ideal=False)
    ref = ltr[0]
    for row in ltr:
        assert max_shift(ref, row) < 1e-6
    for row in rtl:
        assert max_shift(ref, row) <= 4 * STEP + 1e-9  # < 0.05 mm, vs 0.4 mm for the old bug


def test_rows_land_at_the_image_position() -> None:
    ltr, _ = centers(compile_image(), ideal=True)
    xs = sorted(ltr[0].values())
    # first pixel starts at posleft = x + pxsize/2 and pixels are pxsize/2 wide
    assert xs[0] == pytest.approx(100.0 + 0.2 + 0.1)
    assert xs[1] - xs[0] == pytest.approx(0.2)
    assert len(xs) == COLS - 2


def test_bidir_offset_shifts_only_rtl_rows() -> None:
    off = 0.3
    ltr0, rtl0 = centers(compile_image(), ideal=True)
    ltr1, rtl1 = centers(compile_image(offset=off), ideal=True)
    assert ltr0 == ltr1
    for a, b in zip(rtl0, rtl1):
        assert set(a) == set(b)
        for v in a:
            assert b[v] - a[v] == pytest.approx(off)


def test_simulation_catches_the_old_reversal_bug() -> None:
    """Re-create the old patch (reverse the whole row) and check it is off by one pxsize."""
    compiled = compile_image()
    full_row = next(op.pixels for op in compiled if isinstance(op, ops.RasterData))
    buggy: list[ops.Op] = []
    n = 0
    for op in compiled:
        if isinstance(op, ops.RasterData):
            if n % 2 == 1:  # what the old patch sent: reversed(row[start:end])
                op = ops.RasterData(full_row[::-1])
            n += 1
        buggy.append(op)
    ltr, rtl = centers(buggy, ideal=True)
    ref = ltr[0]
    shifts = [rtl[0][v] - ref[v] for v in rtl[0] if v in ref]
    assert shifts and all(s == pytest.approx(-0.4) for s in shifts)
