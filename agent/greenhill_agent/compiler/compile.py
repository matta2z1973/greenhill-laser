"""Compile a greenhill-job v1 dict into machine ops (port of job_laser in driveboard.py).

The op sequence for cut/score passes and the job prologue/epilogue is exactly what
the old job_laser emitted for an equivalent .dba, which the golden tests check
byte-for-byte. Fill and image rows are bidirectional by design and differ from the
old code (see fill.py and the R->L notes in _emit_image).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable

from .. import ops
from ..profile import MachineProfile
from .fill import fill_spans, transpose_polygons
from .pathopt import sort_by_seektime
from .raster import ImageDecodeError, decode_data_url, prepare_image
from .validate import JobValidationError, validate_job

MIN_PXSIZE = 0.01  # old code: max(pxsize, 0.01) to prevent div by 0


@dataclass
class PassSummary:
    index: int
    type: str
    label: str
    speed: float
    power: float
    repeat: int
    items: int  # polylines / polygons / images
    lines: int = 0  # scanlines or raster rows emitted (per repeat)


@dataclass
class CompiledJob:
    name: str
    air_assist: bool
    ops: list[ops.Op]
    passes: list[PassSummary]
    warnings: list[str] = field(default_factory=list)


class _Emitter:
    """Appends ops and tracks the head position (needed for path ordering)."""

    def __init__(self) -> None:
        self.ops: list[ops.Op] = []
        self.x = 0.0
        self.y = 0.0

    def add(self, op: ops.Op) -> None:
        self.ops.append(op)
        if isinstance(op, (ops.Move, ops.RasterMove)):
            if op.x is not None:
                self.x = op.x
            if op.y is not None:
                self.y = op.y


def _clamp(v: float, lo: float, hi: float) -> float:
    return min(max(v, lo), hi)


def compile_job(job: Any, profile: MachineProfile) -> CompiledJob:
    """Validate and compile. Raises JobValidationError with readable messages."""
    validate_job(job, profile.bed_width, profile.bed_height)
    air = job.get("airAssist", True)
    em = _Emitter()
    summaries: list[PassSummary] = []
    warnings: list[str] = []

    em.add(ops.AirAssist(False))  # reset valves
    for idx, ps in enumerate(job["passes"]):
        ptype = ps["type"]
        repeat = ps.get("repeat", 1)
        pxsize = max(float(ps.get("pxsize", profile.pxsize)), MIN_PXSIZE)
        vertical = ps.get("direction", "horizontal") == "vertical"
        bidir = ps.get("bidirectional", True)
        summary = PassSummary(idx + 1, ptype, ps.get("label", ""), ps["speed"], ps["power"],
                              repeat, 0)
        # pass prologue, identical to job_laser
        em.add(ops.SetIntensity(0.0))
        pixel_width = pxsize / 2.0
        along_px = pixel_width  # length of one pixel along a raster line, as burned
        if vertical and ptype == "engrave-image":
            # planner.c converts pixel width to steps with CONFIG_X_STEPS_PER_MM, but a
            # vertical raster line counts Y steps, so scale by Y/X. The protocol carries
            # 3 decimals, so the firmware gets the rounded value: the image is resampled
            # to the pixel length that actually burns, keeping its size right.
            pixel_width = round(pixel_width * profile.y_steps_per_mm / profile.x_steps_per_mm, 3)
            along_px = pixel_width * profile.x_steps_per_mm / profile.y_steps_per_mm
        em.add(ops.SetPixelWidth(pixel_width))
        if air:
            em.add(ops.AirAssist(True))
        em.add(ops.Absolute())

        if ptype in ("cut", "score"):
            ordered = sort_by_seektime(ps["polylines"], (em.x, em.y),
                                       inside_first=ps.get("insideFirst", False))
            summary.items = len(ordered)
            for _ in range(repeat):
                _emit_polylines(em, ordered, ps["speed"], ps["power"], profile.seekrate)
        elif ptype == "engrave-fill":
            polys = transpose_polygons(ps["polygons"]) if vertical else ps["polygons"]
            rows = fill_spans(polys, pxsize)
            summary.items = len(ps["polygons"])
            summary.lines = len(rows)
            for _ in range(repeat):
                _emit_fill(em, rows, ps["speed"], ps["power"], profile, vertical, bidir)
        else:
            images = []
            for j, img in enumerate(ps["images"]):
                try:
                    pil = decode_data_url(img["data"])
                    images.append((img, prepare_image(pil, img["width"], img["height"], pxsize,
                                                      vertical, along_px)))
                except ImageDecodeError as e:
                    raise JobValidationError([f"pass {idx + 1} (engrave-image), image {j + 1}: {e}"]) from e
            summary.items = len(images)
            for _ in range(repeat):
                summary.lines = 0
                for img, raster in images:
                    summary.lines += _emit_image(em, img, raster, pxsize, ps["speed"],
                                                 ps["power"], profile, warnings, vertical, bidir,
                                                 along_px)

        if air:
            em.add(ops.AirAssist(False))
        summaries.append(summary)

    # epilogue: leave machine in absolute mode and return to origin
    em.add(ops.Absolute())
    em.add(ops.SetFeedrate(profile.seekrate))
    em.add(ops.SetIntensity(0.0))
    em.add(ops.Move(0, 0, 0))
    return CompiledJob(job["name"], air, em.ops, summaries, warnings)


def _emit_polylines(em: _Emitter, lines: list, speed: float, power: float, seekrate: float) -> None:
    """job_laser's "path" branch: seek to the first vertex, feed through the rest."""
    for line in lines:
        em.add(ops.SetFeedrate(seekrate))
        em.add(ops.SetIntensity(0.0))
        em.add(ops.Move(line[0][0], line[0][1]))
        if len(line) > 1:
            em.add(ops.SetFeedrate(speed))
            em.add(ops.SetIntensity(power))
            for pt in line[1:]:
                em.add(ops.Move(pt[0], pt[1]))


def _frame(vertical: bool) -> Callable[[float, float], tuple[float, float]]:
    """(along the line, across the lines) -> (x, y)."""
    return (lambda u, v: (v, u)) if vertical else (lambda u, v: (u, v))


def _emit_fill(em: _Emitter, rows: list, speed: float, power: float, profile: MachineProfile,
               vertical: bool = False, bidir: bool = True) -> None:
    """Scanlines: seek to the lead-in, then sweep at feed speed.

    Bidirectional: alternate lines run backwards (right to left, or bottom to top for
    vertical). One-direction: every line runs forward; the seek to each line's lead-in
    is the laser-off return. Gaps between spans are crossed at feed speed with the
    laser off so the head keeps a constant velocity; gaps longer than 4 lead-ins are
    split into separate sweeps with their own lead-in/out, since seeking is faster.
    Rows come in the line frame: (across, [(along_start, along_end), ...]).
    """
    leadin = profile.fill_leadin
    width = profile.bed_height if vertical else profile.bed_width  # along the line
    xy = _frame(vertical)
    max_gap = max(4 * leadin, 1.0)
    for n, (y, spans) in enumerate(rows):
        rtl = bidir and n % 2 == 1
        if rtl:
            off = profile.raster_bidir_offset_y_mm if vertical else profile.raster_bidir_offset_mm
            spans = [(_clamp(b + off, 0, width), _clamp(a + off, 0, width)) for a, b in reversed(spans)]
        d = -1.0 if rtl else 1.0
        # split into sweeps at big gaps
        sweeps: list[list[tuple[float, float]]] = [[spans[0]]]
        for s in spans[1:]:
            if abs(s[0] - sweeps[-1][-1][1]) > max_gap:
                sweeps.append([s])
            else:
                sweeps[-1].append(s)
        for sweep in sweeps:
            em.add(ops.SetFeedrate(profile.seekrate))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(*xy(_clamp(sweep[0][0] - d * leadin, 0, width), y)))
            em.add(ops.SetFeedrate(speed))
            for a, b in sweep:
                em.add(ops.SetIntensity(0.0))
                em.add(ops.Move(*xy(a, y)))
                em.add(ops.SetIntensity(power))
                em.add(ops.Move(*xy(b, y)))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(*xy(_clamp(sweep[-1][1] + d * leadin, 0, width), y)))


def _emit_image(em: _Emitter, img: dict, raster, pxsize: float, speed: float, power: float,
                profile: MachineProfile, warnings: list[str], vertical: bool = False,
                bidir: bool = True, along_px: float | None = None) -> int:
    """Raster one image, alternating direction per emitted row. Returns rows emitted.

    Written for horizontal rows (x along the line); vertical rasters run the same code
    in a swapped frame (columns top to bottom, lead-ins along y, the y bidir offset).
    One-direction (bidir=False) runs every row forward; the seek to the next row's
    lead-in is the laser-off return.

    The raster move runs from posleft = x + pxsize/2 to posright = x + width - pxsize/2,
    i.e. 2 pixels (of pxsize/2) shorter than the image, so the firmware fires only
    px_w - 2 pixels per row and discards the rest when the block ends.
    L->R rows send the whole row, as the old code did (firmware uses row[0:px_w-2]).
    R->L rows must send that same subset reversed: row[0:px_w-2][::-1]. The old
    bidirectional patch reversed the full row, which put R->L rows one pxsize left.
    Rows that are entirely white are skipped.
    """
    xy = _frame(vertical)
    if vertical:  # "x" below means "along the line", "y" across the lines
        width = profile.bed_height
        posx, posy = float(img["y"]), float(img["x"])
        size_w = float(img["height"])
        before, after, axis = "above", "below", "y"
        off = profile.raster_bidir_offset_y_mm
    else:
        width = profile.bed_width
        posx, posy = float(img["x"]), float(img["y"])
        size_w = float(img["width"])
        before, after, axis = "left of", "right of", "x"
        off = profile.raster_bidir_offset_mm
    leadin = posx - profile.raster_leadin
    if leadin < 0:
        warnings.append(f"not enough lead-in space {before} image at {axis}={posx:g}")
        leadin = 0.0
    leadout = posx + size_w + profile.raster_leadin
    if leadout > width:
        warnings.append(f"not enough lead-out space {after} image at {axis}={posx:g}")
        leadout = width
    posleft = posx + 0.5 * pxsize
    posright = posx + size_w - 0.5 * pxsize
    if vertical and along_px:
        # Same layout in pixels (one pixel in, px_w - 2 burned), but in the pixel length the
        # firmware really burns on Y. Ends quantized here to the protocol's 0.001 mm, the
        # length rounded down, so the firmware can never fire one pixel more than we send.
        posleft = round(posx + along_px, 3)
        posright = round(posleft + math.floor((raster.px_w - 2) * along_px * 1000 + 1e-6) / 1000, 3)
    seek = profile.seekrate
    used = raster.px_w - 2  # pixels the firmware actually consumes per row
    line_y = posy + 0.5 * pxsize
    emitted = 0
    for line in range(raster.px_h):
        row = raster.row(line)
        if min(row) >= 254:  # 254 and 255 both encode to zero power
            line_y += pxsize
            continue
        if not bidir or emitted % 2 == 0:  # left to right, exactly as job_laser
            em.add(ops.SetFeedrate(seek))
            em.add(ops.Move(*xy(leadin, line_y)))
            em.add(ops.SetFeedrate(speed))
            em.add(ops.Move(*xy(posleft, line_y)))
            em.add(ops.SetIntensity(power))
            em.add(ops.RasterMove(*xy(posright, line_y)))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(*xy(leadout, line_y)))
            em.add(ops.RasterData(row))
        else:  # right to left, same pixel subset reversed, shifted by the bidir offset
            em.add(ops.SetFeedrate(seek))
            em.add(ops.Move(*xy(_clamp(leadout + off, 0, width), line_y)))
            em.add(ops.SetFeedrate(speed))
            em.add(ops.Move(*xy(posright + off, line_y)))
            em.add(ops.SetIntensity(power))
            em.add(ops.RasterMove(*xy(posleft + off, line_y)))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(*xy(_clamp(leadin + off, 0, width), line_y)))
            em.add(ops.RasterData(row[:used][::-1]))
        emitted += 1
        line_y += pxsize
    return emitted
