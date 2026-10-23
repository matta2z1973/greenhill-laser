from __future__ import annotations

import base64
import copy
import io
from typing import Any

import pytest
from PIL import Image

from greenhill_agent import ops
from greenhill_agent.compiler import JobValidationError, compile_job, estimate
from greenhill_agent.compiler.fill import fill_spans
from greenhill_agent.compiler.pathopt import sort_by_seektime
from greenhill_agent.profile import MachineProfile

PROFILE = MachineProfile()
SQUARE = [[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]


def job(*passes: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {"format": "greenhill-job", "version": 1, "name": "t", "passes": list(passes), **extra}


def cut(**kw: Any) -> dict[str, Any]:
    return {"type": "cut", "speed": 600, "power": 80, "polylines": [SQUARE], **kw}


def data_url(img: Image.Image, fmt: str = "PNG") -> str:
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    mime = "jpeg" if fmt == "JPEG" else fmt.lower()
    return f"data:image/{mime};base64," + base64.b64encode(buf.getvalue()).decode()


def errors(j: Any) -> list[str]:
    with pytest.raises(JobValidationError) as e:
        compile_job(j, PROFILE)
    return e.value.errors


# ---------------------------------------------------------------- validation

def test_doc_example_is_valid() -> None:
    example = job(
        {"type": "engrave-fill", "speed": 3000, "power": 20, "pxsize": 0.2,
         "polygons": [[[[20, 20], [40, 20], [40, 40], [20, 40], [20, 20]]]]},
        {"type": "cut", "speed": 600, "power": 80, "repeat": 1, "polylines": [SQUARE]})
    compiled = compile_job(example, PROFILE)
    assert [p.type for p in compiled.passes] == ["engrave-fill", "cut"]


@pytest.mark.parametrize("mutate, needle", [
    (lambda j: j.update(format="other"), '"format" must be "greenhill-job"'),
    (lambda j: j.update(version=2), 'unsupported "version" 2'),
    (lambda j: j.pop("name"), 'missing "name"'),
    (lambda j: j.update(airAssist="yes"), '"airAssist" must be true or false'),
    (lambda j: j.update(passes=[]), "job has no passes"),
    (lambda j: j["passes"][0].update(type="etch"), "unknown type 'etch'"),
    (lambda j: j["passes"][0].pop("speed"), 'missing "speed"'),
    (lambda j: j["passes"][0].update(speed=0), '"speed" must be a number > 0'),
    (lambda j: j["passes"][0].update(speed=True), '"speed" must be a number > 0'),
    (lambda j: j["passes"][0].update(power=101), '"power" must be between 0 and 100'),
    (lambda j: j["passes"][0].update(power=-1), '"power" must be between 0 and 100'),
    (lambda j: j["passes"][0].pop("power"), 'missing "power"'),
    (lambda j: j["passes"][0].update(repeat=0), '"repeat" must be a whole number >= 1'),
    (lambda j: j["passes"][0].update(repeat=1.5), '"repeat" must be a whole number >= 1'),
    (lambda j: j["passes"][0].pop("polylines"), 'missing "polylines"'),
    (lambda j: j["passes"][0].update(polylines=[[[1, 1]]]), "needs at least 2 points"),
    (lambda j: j["passes"][0].update(polylines=[[[1, 1], [1300, 5]]]),
     "point (1300, 5) is outside the bed (1220 x 610 mm)"),
    (lambda j: j["passes"][0].update(polylines=[[[1, 1], [5, -0.5]]]), "outside the bed"),
    (lambda j: j["passes"][0].update(polylines=[[[1, 1], [5, "x"]]]), "expected a point [x, y]"),
    (lambda j: j["passes"][0].update(polylines=[[[1, 1], [float("nan"), 1]]]), "expected a point"),
])
def test_validation_messages(mutate, needle: str) -> None:  # type: ignore[no-untyped-def]
    j = job(cut(label="red"))
    mutate(j)
    errs = errors(j)
    assert any(needle in e for e in errs), errs


def test_validation_names_the_pass_and_point() -> None:
    j = job(cut(), cut(label="blue", polylines=[[[0, 0], [10, 10], [2000, 10]]]))
    assert errors(j) == ['pass 2 (cut "blue"), polyline 1, point 3: point (2000, 10) is outside '
                         'the bed (1220 x 610 mm)']


def test_validation_reports_many_problems_at_once() -> None:
    j = job(cut(speed=-1, power=200), {"type": "nope"})
    assert len(errors(j)) == 3


def test_validation_fill_and_image_fields() -> None:
    errs = errors(job({"type": "engrave-fill", "speed": 1, "power": 1, "polygons": [[[[0, 0], [1, 1]]]]}))
    assert any('missing "pxsize"' in e for e in errs)
    assert any("a ring needs at least 3 points" in e for e in errs)
    errs = errors(job({"type": "engrave-image", "speed": 1, "power": 1, "pxsize": 0,
                       "images": [{"data": "nope", "x": 1200, "y": 0, "width": 30, "height": 10}]}))
    assert any('"pxsize" must be a number > 0' in e for e in errs)
    assert any("data:image" in e for e in errs)
    assert any("image (1200, 0) to (1230, 10) is outside the bed" in e for e in errs)


def test_bed_edge_is_inclusive() -> None:
    compile_job(job(cut(polylines=[[[0, 0], [1220, 610]]])), PROFILE)


def test_not_a_dict() -> None:
    assert errors([1, 2]) == ["job must be a JSON object"]


# ---------------------------------------------------------------- vector passes

def test_air_assist_default_on_and_off() -> None:
    on = compile_job(job(cut()), PROFILE).ops
    off = compile_job(job(cut(), airAssist=False), PROFILE).ops
    assert on.count(ops.AirAssist(True)) == 1 and on[0] == ops.AirAssist(False)
    assert ops.AirAssist(True) not in off and off[0] == ops.AirAssist(False)


def test_repeat_runs_the_pass_body_n_times() -> None:
    once = compile_job(job(cut()), PROFILE).ops
    thrice = compile_job(job(cut(repeat=3)), PROFILE).ops
    lasered = lambda o: [x for x in o if isinstance(x, ops.Move)]  # noqa: E731
    assert len(lasered(thrice)) == 3 * (len(lasered(once)) - 1) + 1  # + return to origin


def test_epilogue_returns_to_origin() -> None:
    o = compile_job(job(cut()), PROFILE).ops
    assert o[-4:] == [ops.Absolute(), ops.SetFeedrate(6000.0), ops.SetIntensity(0.0), ops.Move(0, 0, 0)]


def test_pathopt_reorders_and_reverses() -> None:
    lines = [[[100, 0], [200, 0]], [[50, 0], [10, 0]], [[300, 0], [210, 0]]]
    out = sort_by_seektime(copy.deepcopy(lines))
    assert out == [[[10, 0], [50, 0]], [[100, 0], [200, 0]], [[210, 0], [300, 0]]]
    assert lines[1] == [[50, 0], [10, 0]]  # input untouched


def test_estimate() -> None:
    s = estimate(compile_job(job(cut()), PROFILE).ops)
    assert s.laser_mm == pytest.approx(160)
    assert s.laser_bounds.as_list() == [10, 10, 50, 50]
    assert s.seconds == pytest.approx(160 / 600 * 60 + s.travel_mm / 6000 * 60)


# ---------------------------------------------------------------- fills

def spans_at(polys, pxsize=1.0):  # type: ignore[no-untyped-def]
    return {round(y, 6): s for y, s in fill_spans(polys, pxsize)}


def test_fill_square_scanlines_centered_in_bands() -> None:
    rows = fill_spans([[[[20, 20], [40, 20], [40, 40], [20, 40], [20, 20]]]], 2.0)
    assert [y for y, _ in rows] == [21 + 2 * k for k in range(10)]
    assert all(s == [(20, 40)] for _, s in rows)


def test_fill_hole_even_odd() -> None:
    outer = [[0, 0], [30, 0], [30, 30], [0, 30]]
    hole = [[10, 10], [20, 10], [20, 20], [10, 20]]
    rows = spans_at([[outer, hole]])
    assert rows[15.5] == [(0, 10), (20, 30)]
    assert rows[5.5] == [(0, 30)]


def test_fill_overlapping_polygons_union_not_cancel() -> None:
    a = [[[0, 0], [20, 0], [20, 10], [0, 10]]]
    b = [[[10, 0], [30, 0], [30, 10], [10, 10]]]
    assert spans_at([a, b])[5.5] == [(0, 30)]


def test_fill_scanline_through_vertex_counts_once() -> None:
    # diamond with side vertices exactly on scanline y=10.5, and a shape whose
    # scanline passes through a non-extremum vertex (the old fills.js lost parity)
    diamond = [[[10, 0], [20, 10.5], [10, 21], [0, 10.5]]]
    assert spans_at([diamond])[10.5] == [(0, 20)]
    zig = [[[0, 0], [10, 0], [10, 5.5], [12, 10], [0, 10]]]
    assert spans_at([zig])[5.5] == [(0, 10)]


def test_fill_rows_alternate_direction_with_leadin_and_offset() -> None:
    poly = [[[100, 100], [120, 100], [120, 104], [100, 104]]]
    profile = MachineProfile(raster_bidir_offset_mm=0.25)
    o = compile_job(job({"type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 2,
                         "polygons": [poly]}), profile).ops
    lit = []
    power = 0.0
    x = 0.0
    for op in o:
        if isinstance(op, ops.SetIntensity):
            power = op.percent
        elif isinstance(op, ops.Move):
            if power > 0:
                lit.append((x, op.x, op.y))
            x = op.x
    assert lit == [(100, 120, 101), (120.25, 100.25, 103)]
    seeks = [op for op in o if isinstance(op, ops.Move)]
    assert ops.Move(90, 101) in seeks and ops.Move(130.25, 103) in seeks  # 10 mm lead-in


def test_fill_leadin_clamped_to_bed() -> None:
    poly = [[[2, 10], [1218, 10], [1218, 12], [2, 12]]]
    o = compile_job(job({"type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 2,
                         "polygons": [poly]}), PROFILE).ops
    xs = [op.x for op in o if isinstance(op, ops.Move) and op.x is not None]
    assert min(xs) == 0 and max(xs) == 1220


def test_fill_splits_sweeps_at_large_gaps() -> None:
    a = [[[10, 10], [20, 10], [20, 12], [10, 12]]]
    b = [[[500, 10], [510, 10], [510, 12], [500, 12]]]
    o = compile_job(job({"type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 2,
                         "polygons": [a, b]}), PROFILE).ops
    # two sweeps on the one scanline -> two seeks at seekrate besides the epilogue
    assert sum(1 for op in o if op == ops.SetFeedrate(6000)) == 3


# ---------------------------------------------------------------- images

def image_job(img_url: str, w: float = 8, h: float = 2, pxsize: float = 0.4, x: float = 100) -> dict:
    return job({"type": "engrave-image", "speed": 3000, "power": 40, "pxsize": pxsize,
                "images": [{"data": img_url, "x": x, "y": 50, "width": w, "height": h}]})


def raster_rows(o: list[ops.Op]) -> list[bytes]:
    return [op.pixels for op in o if isinstance(op, ops.RasterData)]


def test_transparent_png_composites_on_white_and_is_skipped() -> None:
    img = Image.new("RGBA", (40, 5), (0, 0, 0, 0))  # black but fully transparent
    assert raster_rows(compile_job(image_job(data_url(img)), PROFILE).ops) == []


def test_alpha_composite_partial() -> None:
    img = Image.new("RGBA", (40, 5), (0, 0, 0, 128))
    rows = raster_rows(compile_job(image_job(data_url(img)), PROFILE).ops)
    assert rows and set(rows[0]) == {127}


def test_jpeg_data_url_decodes() -> None:
    img = Image.new("RGB", (80, 10), (0, 0, 0))
    rows = raster_rows(compile_job(image_job(data_url(img, "JPEG")), PROFILE).ops)
    assert len(rows) == 5 and len(rows[0]) == 40 and len(rows[1]) == 38
    assert max(rows[0]) < 10


def test_image_resized_to_raster_grid() -> None:
    img = Image.new("L", (7, 3), 0)
    o = compile_job(image_job(data_url(img), w=10, h=4, pxsize=0.2), PROFILE).ops
    rows = raster_rows(o)
    assert len(rows) == 20 and len(rows[0]) == 100  # 10/0.1 x 4/0.2


def test_white_rows_skipped_and_direction_alternates_on_emitted_rows() -> None:
    img = Image.new("L", (40, 5), 255)
    for x in range(40):
        img.putpixel((x, 0), 0)
        img.putpixel((x, 3), 0)
    o = compile_job(image_job(data_url(img)), PROFILE).ops
    moves = [op for op in o if isinstance(op, ops.RasterMove)]
    assert [round(m.y, 3) for m in moves] == [50.2, 51.4]
    assert moves[0].x == pytest.approx(107.8) and moves[1].x == pytest.approx(100.2)


def test_raster_leadin_clamped_with_warning() -> None:
    img = Image.new("L", (40, 1), 0)
    c = compile_job(image_job(data_url(img), h=0.4, x=5), PROFILE)
    assert ops.Move(0.0, 50.2) in c.ops
    assert any("lead-in" in w for w in c.warnings)


def test_bad_image_data_is_a_validation_error() -> None:
    errs = errors(image_job("data:image/png;base64,bm90IGFuIGltYWdl"))
    assert errs and "could not read image" in errs[0]


def test_image_too_small_for_pxsize() -> None:
    img = Image.new("L", (4, 4), 0)
    errs = errors(image_job(data_url(img), w=0.4, h=0.2))
    assert "too small" in errs[0]
