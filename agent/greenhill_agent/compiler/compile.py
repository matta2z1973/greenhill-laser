"""Compile a greenhill-job v1 dict into machine ops (port of job_laser in driveboard.py).

The op sequence for cut/score passes and the job prologue/epilogue is exactly what
the old job_laser emitted for an equivalent .dba, which the golden tests check
byte-for-byte. Fill and image rows are bidirectional by design and differ from the
old code (see fill.py and the R->L notes in _emit_image).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .. import ops
from ..profile import MachineProfile
from .fill import fill_spans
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
        summary = PassSummary(idx + 1, ptype, ps.get("label", ""), ps["speed"], ps["power"],
                              repeat, 0)
        # pass prologue, identical to job_laser
        em.add(ops.SetIntensity(0.0))
        em.add(ops.SetPixelWidth(pxsize / 2.0))
        if air:
            em.add(ops.AirAssist(True))
        em.add(ops.Absolute())

        if ptype in ("cut", "score"):
            ordered = sort_by_seektime(ps["polylines"], (em.x, em.y))
            summary.items = len(ordered)
            for _ in range(repeat):
                _emit_polylines(em, ordered, ps["speed"], ps["power"], profile.seekrate)
        elif ptype == "engrave-fill":
            rows = fill_spans(ps["polygons"], pxsize)
            summary.items = len(ps["polygons"])
            summary.lines = len(rows)
            for _ in range(repeat):
                _emit_fill(em, rows, ps["speed"], ps["power"], profile)
        else:
            images = []
            for j, img in enumerate(ps["images"]):
                try:
                    pil = decode_data_url(img["data"])
                    images.append((img, prepare_image(pil, img["width"], img["height"], pxsize)))
                except ImageDecodeError as e:
                    raise JobValidationError([f"pass {idx + 1} (engrave-image), image {j + 1}: {e}"]) from e
            summary.items = len(images)
            for _ in range(repeat):
                summary.lines = 0
                for img, raster in images:
                    summary.lines += _emit_image(em, img, raster, pxsize, ps["speed"],
                                                 ps["power"], profile, warnings)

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


def _emit_fill(em: _Emitter, rows: list, speed: float, power: float, profile: MachineProfile) -> None:
    """Bidirectional scanlines: seek to the lead-in, then sweep at feed speed.

    Gaps between spans are crossed at feed speed with the laser off so the head
    keeps a constant velocity; gaps longer than 4 lead-ins are split into separate
    sweeps with their own lead-in/out, since seeking across them is faster.
    """
    leadin = profile.fill_leadin
    width = profile.bed_width
    max_gap = max(4 * leadin, 1.0)
    for n, (y, spans) in enumerate(rows):
        rtl = n % 2 == 1
        if rtl:
            off = profile.raster_bidir_offset_mm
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
            em.add(ops.Move(_clamp(sweep[0][0] - d * leadin, 0, width), y))
            em.add(ops.SetFeedrate(speed))
            for a, b in sweep:
                em.add(ops.SetIntensity(0.0))
                em.add(ops.Move(a, y))
                em.add(ops.SetIntensity(power))
                em.add(ops.Move(b, y))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(_clamp(sweep[-1][1] + d * leadin, 0, width), y))


def _emit_image(em: _Emitter, img: dict, raster, pxsize: float, speed: float, power: float,
                profile: MachineProfile, warnings: list[str]) -> int:
    """Raster one image, alternating direction per emitted row. Returns rows emitted.

    The raster move runs from posleft = x + pxsize/2 to posright = x + width - pxsize/2,
    i.e. 2 pixels (of pxsize/2) shorter than the image, so the firmware fires only
    px_w - 2 pixels per row and discards the rest when the block ends.
    L->R rows send the whole row, as the old code did (firmware uses row[0:px_w-2]).
    R->L rows must send that same subset reversed: row[0:px_w-2][::-1]. The old
    bidirectional patch reversed the full row, which put R->L rows one pxsize left.
    Rows that are entirely white are skipped.
    """
    width = profile.bed_width
    posx, posy = float(img["x"]), float(img["y"])
    size_w = float(img["width"])
    leadin = posx - profile.raster_leadin
    if leadin < 0:
        warnings.append(f"not enough lead-in space left of image at x={posx:g}")
        leadin = 0.0
    leadout = posx + size_w + profile.raster_leadin
    if leadout > width:
        warnings.append(f"not enough lead-out space right of image at x={posx:g}")
        leadout = width
    posleft = posx + 0.5 * pxsize
    posright = posx + size_w - 0.5 * pxsize
    off = profile.raster_bidir_offset_mm
    seek = profile.seekrate
    used = raster.px_w - 2  # pixels the firmware actually consumes per row
    line_y = posy + 0.5 * pxsize
    emitted = 0
    for line in range(raster.px_h):
        row = raster.row(line)
        if min(row) >= 254:  # 254 and 255 both encode to zero power
            line_y += pxsize
            continue
        if emitted % 2 == 0:  # left to right, exactly as job_laser
            em.add(ops.SetFeedrate(seek))
            em.add(ops.Move(leadin, line_y))
            em.add(ops.SetFeedrate(speed))
            em.add(ops.Move(posleft, line_y))
            em.add(ops.SetIntensity(power))
            em.add(ops.RasterMove(posright, line_y))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(leadout, line_y))
            em.add(ops.RasterData(row))
        else:  # right to left, same pixel subset reversed, shifted by the bidir offset
            em.add(ops.SetFeedrate(seek))
            em.add(ops.Move(_clamp(leadout + off, 0, width), line_y))
            em.add(ops.SetFeedrate(speed))
            em.add(ops.Move(posright + off, line_y))
            em.add(ops.SetIntensity(power))
            em.add(ops.RasterMove(posleft + off, line_y))
            em.add(ops.SetIntensity(0.0))
            em.add(ops.Move(_clamp(leadin + off, 0, width), line_y))
            em.add(ops.RasterData(row[:used][::-1]))
        emitted += 1
        line_y += pxsize
    return emitted
