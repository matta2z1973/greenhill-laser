"""Raster options (docs/job-format.md): direction horizontal/vertical, bidirectional on/off.

Pixel placement is checked on the encoded bytes with tests/fwsim.py, which models the
firmware converting pixel width with X steps/mm even on Y lines (planner.c line 88).
"""

from __future__ import annotations

import base64
import copy
import io
import json
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from greenhill_agent import ops
from greenhill_agent.compiler import JobValidationError, compile_job, estimate
from greenhill_agent.driveboard.encoder import encode
from greenhill_agent.profile import MachineProfile

from fwsim import X_STEPS_PER_MM, Y_STEPS_PER_MM, parse, pixel_centers

GOLDEN = Path(__file__).parent / "golden"
N = 40  # pixels along a line, all with distinct data bytes


def png(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def gradient_along(vertical: bool, lines: int = 6) -> Image.Image:
    """Gray 6*k at position k along the line, the same on every line."""
    w, h = (lines, N) if vertical else (N, lines)
    img = Image.new("L", (w, h))
    for y in range(h):
        for x in range(w):
            img.putpixel((x, y), 6 * (y if vertical else x))
    return img


def image_job(vertical: bool, bidir: bool | None = None, pxsize: float = 0.4,
              x: float = 100, y: float = 50, lines: int = 6) -> dict[str, Any]:
    along, across = N * pxsize / 2, lines * pxsize
    ps: dict[str, Any] = {"type": "engrave-image", "speed": 3000, "power": 50, "pxsize": pxsize,
                          "direction": "vertical" if vertical else "horizontal",
                          "images": [{"data": png(gradient_along(vertical, lines)), "x": x, "y": y,
                                      "width": across if vertical else along,
                                      "height": along if vertical else across}]}
    if bidir is not None:
        ps["bidirectional"] = bidir
    return {"format": "greenhill-job", "version": 1, "name": "r", "passes": [ps]}


def rasters(job: dict[str, Any], profile: MachineProfile | None = None):  # type: ignore[no-untyped-def]
    return parse(encode(compile_job(job, profile or MachineProfile()).ops)).rasters


# ------------------------------------------------------------------ vertical images

@pytest.mark.parametrize("pxsize", [0.4, 0.2, 0.1])
def test_vertical_image_every_pixel_lands_at_its_y(pxsize: float) -> None:
    lines = rasters(image_job(vertical=True, pxsize=pxsize))
    assert len(lines) == 6 and all(r.axis == 1 for r in lines)
    assert [r.direction for r in lines] == [1, -1, 1, -1, 1, -1]  # down, up, ...
    # the pixel length the firmware really burns: 3-decimal width, scaled X->Y
    sent = round(pxsize / 2 * Y_STEPS_PER_MM / X_STEPS_PER_MM, 3)
    pw = sent * X_STEPS_PER_MM / Y_STEPS_PER_MM
    assert abs(pw - pxsize / 2) / (pxsize / 2) < 0.006  # within 0.6% of nominal
    assert N * pw == pytest.approx(N * pxsize / 2, abs=pw)  # image keeps its size
    for r in lines:
        centers = pixel_centers(r, ideal=True)
        assert len(centers) == N - 2  # raster line is 2 pixels shorter, as horizontally
        for k in range(N - 2):
            byte = int(0.5 * (255 - 6 * k)) + 128
            # pixel k centred at y + pxsize/2 + (k + 0.5) * pxsize/2, in both directions
            assert centers[byte] == pytest.approx(50 + pw + (k + 0.5) * pw, abs=2e-3)
    # lines step across x, one per image column
    assert [round(r.across, 6) for r in lines] == [round(100 + pxsize / 2 + i * pxsize, 6) for i in range(6)]


def test_vertical_pixel_width_is_scaled_for_the_y_axis() -> None:
    compiled = compile_job(image_job(vertical=True), MachineProfile())
    pw = next(op.width for op in compiled.ops if isinstance(op, ops.SetPixelWidth))
    # Y/X scaled, rounded to the protocol's 3 decimals
    assert pw == pytest.approx(round(0.2 * 90.90909090 / 88.88888888, 3)) == pytest.approx(0.205)
    # without the correction the image would come out ~2.2% short
    uncorrected = MachineProfile(y_steps_per_mm=X_STEPS_PER_MM)
    r = rasters(image_job(vertical=True), uncorrected)[0]
    c = pixel_centers(r, ideal=True)
    first, last = int(0.5 * 255) + 128, int(0.5 * (255 - 6 * (N - 3))) + 128
    span = c[last] - c[first]
    assert span == pytest.approx((N - 3) * 0.2 * X_STEPS_PER_MM / Y_STEPS_PER_MM, rel=1e-3)
    assert span < (N - 3) * 0.2 * 0.98
    corrected = pixel_centers(rasters(image_job(vertical=True))[0], ideal=True)
    assert corrected[last] - corrected[first] == pytest.approx((N - 3) * 0.2, rel=0.003)


def test_vertical_step_model_matches_within_firmware_step_lag() -> None:
    lines = rasters(image_job(vertical=True))
    ref = pixel_centers(lines[0], ideal=False)
    for r in lines[1:]:
        c = pixel_centers(r, ideal=False)
        assert set(c) == set(ref)
        assert max(abs(c[v] - ref[v]) for v in ref) <= 4 / Y_STEPS_PER_MM + 1e-9


def test_vertical_leadins_run_along_y_and_clamp_to_bed() -> None:
    job = image_job(vertical=True, y=5)  # 20 mm lead-in would go above the bed
    c = compile_job(job, MachineProfile())
    seeks = [op for op in c.ops if isinstance(op, ops.Move) and op.x is not None and op.y is not None]
    assert ops.Move(100.2, 0.0) in seeks  # lead-in clamped to y=0, laser off
    assert ops.Move(100.2, 5 + 8 + 20) in seeks  # lead-out 20 mm below the image
    assert any("not enough lead-in space above image at y=5" in w for w in c.warnings)
    bed = MachineProfile(bed_height=20)
    c = compile_job(image_job(vertical=True, y=5), bed)
    assert max(op.y for op in c.ops if isinstance(op, ops.Move) and op.y is not None) == 20


def test_vertical_bidir_offset_uses_the_y_setting() -> None:
    base = rasters(image_job(vertical=True))
    shifted = rasters(image_job(vertical=True), MachineProfile(raster_bidir_offset_y_mm=0.3,
                                                               raster_bidir_offset_mm=1.0))
    for a, b in zip(base, shifted):
        ca, cb = pixel_centers(a, ideal=True), pixel_centers(b, ideal=True)
        delta = 0.3 if a.direction < 0 else 0.0
        assert all(cb[v] - ca[v] == pytest.approx(delta) for v in ca)
        assert a.across == pytest.approx(b.across)  # x not touched by the x offset


# ------------------------------------------------------------------ one-direction

@pytest.mark.parametrize("vertical", [False, True])
def test_one_direction_rows_all_run_forward_and_line_up(vertical: bool) -> None:
    lines = rasters(image_job(vertical=vertical, bidir=False))
    assert len(lines) == 6 and all(r.direction == 1 for r in lines)
    ref = pixel_centers(lines[0], ideal=True)
    for r in lines:
        assert pixel_centers(r, ideal=True) == pytest.approx(ref)
        assert len(r.data) == N  # forward rows send the whole row, as before
    ref_step = pixel_centers(lines[0], ideal=False)
    for r in lines:  # same direction, so even the step model is identical
        assert pixel_centers(r, ideal=False) == pytest.approx(ref_step)


def test_one_direction_returns_with_laser_off() -> None:
    c = compile_job(image_job(vertical=False, bidir=False), MachineProfile())
    power, x = 0.0, 0.0
    for op in c.ops:
        if isinstance(op, ops.SetIntensity):
            power = op.percent
        elif isinstance(op, ops.RasterMove):
            assert op.x > x  # every raster line goes left to right
            x = op.x
        elif isinstance(op, ops.Move) and op.x is not None:
            if op.x < x:  # moving back to the left: must be laser off
                assert power == 0
            x = op.x


def test_one_direction_takes_longer_in_the_estimate() -> None:
    profile = MachineProfile()
    bi = estimate(compile_job(image_job(vertical=False), profile).ops)
    one = estimate(compile_job(image_job(vertical=False, bidir=False), profile).ops)
    assert one.laser_mm == pytest.approx(bi.laser_mm)
    assert one.travel_mm > bi.travel_mm and one.seconds > bi.seconds
    vert = estimate(compile_job(image_job(vertical=True), profile).ops)
    assert vert.laser_mm == pytest.approx(bi.laser_mm, rel=0.01)  # same area, rotated lines
    lb = vert.laser_bounds.as_list()
    assert lb[0] == 100.2 and lb[2] == 102.2 and lb[1] == pytest.approx(50.2, abs=0.01)


# ------------------------------------------------------------------ fills

SQUARE = [[[[20, 20], [40, 20], [40, 30], [20, 30], [20, 20]]]]


def fill_job(**opts: Any) -> dict[str, Any]:
    return {"format": "greenhill-job", "version": 1, "name": "f", "passes": [
        {"type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 2, "polygons": SQUARE, **opts}]}


def lit_segments(job: dict[str, Any], profile: MachineProfile | None = None) -> list[tuple]:
    out, power, pos = [], 0.0, (0.0, 0.0)
    for op in compile_job(job, profile or MachineProfile()).ops:
        if isinstance(op, ops.SetIntensity):
            power = op.percent
        elif isinstance(op, ops.Move) and op.x is not None:
            if power > 0:
                out.append((pos, (op.x, op.y)))
            pos = (op.x, op.y)
    return out


def test_vertical_fill_scans_columns() -> None:
    segs = lit_segments(fill_job(direction="vertical"), MachineProfile(raster_bidir_offset_y_mm=0.5))
    assert [a[0] for a, _ in segs] == [21 + 2 * k for k in range(10)]  # columns step across x
    assert all(a[0] == b[0] for a, b in segs)  # each line runs along y
    assert segs[0] == ((21, 20), (21, 30))  # top to bottom
    assert segs[1] == ((23, 30.5), (23, 20.5))  # bottom to top, shifted by the y offset


def test_vertical_fill_leadin_along_y_clamped() -> None:
    poly = [[[[20, 2], [40, 2], [40, 30], [20, 30]]]]
    job = {"format": "greenhill-job", "version": 1, "name": "f", "passes": [
        {"type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 2, "polygons": poly,
         "direction": "vertical"}]}
    moves = [op for op in compile_job(job, MachineProfile()).ops if isinstance(op, ops.Move)]
    assert ops.Move(21, 0) in moves  # 10 mm lead-in clamped at the top edge
    assert ops.Move(21, 40) in moves  # lead-out 10 mm past the bottom of the shape


@pytest.mark.parametrize("direction", ["horizontal", "vertical"])
def test_one_direction_fill(direction: str) -> None:
    segs = lit_segments(fill_job(direction=direction, bidirectional=False))
    axis = 0 if direction == "horizontal" else 1
    assert len(segs) == (5 if direction == "horizontal" else 10)
    assert all(b[axis] > a[axis] for a, b in segs)  # all forward


# ------------------------------------------------------------------ validation + defaults

def test_bad_option_values_are_rejected() -> None:
    with pytest.raises(JobValidationError) as e:
        compile_job(fill_job(direction="diagonal", bidirectional="yes"), MachineProfile())
    msgs = " ".join(e.value.errors)
    assert '"direction" must be "horizontal" or "vertical" (got \'diagonal\')' in msgs
    assert '"bidirectional" must be true or false (got \'yes\')' in msgs


@pytest.mark.parametrize("name", ["image_one_row", "image_bidir"])
def test_explicit_defaults_match_golden_bytes(name: str) -> None:
    job = json.loads((GOLDEN / "cases" / f"{name}.json").read_text(encoding="utf-8"))
    expected = encode(compile_job(job, MachineProfile()).ops)
    with_defaults = copy.deepcopy(job)
    for ps in with_defaults["passes"]:
        if ps["type"].startswith("engrave"):
            ps.update(direction="horizontal", bidirectional=True)
    assert encode(compile_job(with_defaults, MachineProfile()).ops) == expected
