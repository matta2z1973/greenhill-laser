"""Fit check on load: nudge a job that sticks out of the bed back in, if it fits at all.

The web editor places jobs on the nominal bed, so a job at the very edge can be a few mm
outside the measured (effective) bed. Rather than reject it, the whole job is shifted by
the smallest offset that fits, and the kiosk asks for a Trace boundary before Start so
the student checks it is still on their material. A job bigger than the bed can't be
fixed by moving it and is blocked with a plain message.

Bounds are the job's geometry (polylines, fill rings, image rectangles): that is where
the laser fires. Raster lead-ins are not part of it; the compiler clamps those to the bed.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Any

from .preview import job_bounds

_EPS = 1e-6  # same tolerance as validation at the bed edge


@dataclass(frozen=True)
class FitResult:
    job: dict[str, Any]  # shifted copy, or the original if nothing moved
    dx: float = 0.0
    dy: float = 0.0
    warning: str | None = None  # set when the job was moved
    too_big: str | None = None  # set when it can't fit at all (job not moved)
    size: tuple[float, float] | None = None

    @property
    def moved(self) -> bool:
        return bool(self.dx or self.dy)


def _mm(v: float) -> str:
    v = abs(v)
    if v < 0.05:
        return "less than 0.1 mm"
    return f"{v:.1f}".rstrip("0").rstrip(".") + " mm"


def shift_job(job: dict[str, Any], dx: float, dy: float) -> dict[str, Any]:
    """Copy of the job with every coordinate moved by (dx, dy)."""
    out = copy.deepcopy(job)
    for ps in out.get("passes", []):
        for line in ps.get("polylines", []):
            for pt in line:
                pt[0] += dx
                pt[1] += dy
        for poly in ps.get("polygons", []):
            for ring in poly:
                for pt in ring:
                    pt[0] += dx
                    pt[1] += dy
        for im in ps.get("images", []):
            im["x"] += dx
            im["y"] += dy
    return out


def _axis_shift(lo: float, hi: float, size: float) -> float:
    if lo < -_EPS:
        return -lo
    if hi > size + _EPS:
        return size - hi
    return 0.0


def fit_to_bed(job: Any, bed_width: float, bed_height: float) -> FitResult:
    """Shift the job into [0, bed_width] x [0, bed_height] if it sticks out but fits.

    Malformed jobs are returned untouched: validation reports their problems.
    """
    try:
        b = job_bounds(job) if isinstance(job, dict) else None
        if b is None:
            return FitResult(job)
        xmin, ymin, xmax, ymax = (float(v) for v in b)
    except (TypeError, KeyError, IndexError, ValueError):
        return FitResult(job)
    w, h = xmax - xmin, ymax - ymin
    if w > bed_width + _EPS or h > bed_height + _EPS:
        parts = []
        if w > bed_width + _EPS:
            parts.append(f"{w:.0f} mm wide (the bed is {bed_width:g} mm)")
        if h > bed_height + _EPS:
            parts.append(f"{h:.0f} mm tall (the bed is {bed_height:g} mm)")
        return FitResult(job, too_big="This job is too big for the bed: " + " and ".join(parts)
                         + ". Edit the job to make it smaller.", size=(w, h))
    dx = _axis_shift(xmin, xmax, bed_width)
    dy = _axis_shift(ymin, ymax, bed_height)
    if not dx and not dy:
        return FitResult(job, size=(w, h))
    try:
        moved = shift_job(job, dx, dy)
    except (TypeError, KeyError, IndexError):
        return FitResult(job)
    past, moves = [], []
    if dx:
        past.append(f"{_mm(dx)} past the {'right' if dx < 0 else 'left'} edge")
        moves.append(f"{_mm(dx)} {'left' if dx < 0 else 'right'}")
    if dy:  # y grows toward the front of the bed, which is the bottom of the kiosk map
        past.append(f"{_mm(dy)} past the {'bottom' if dy < 0 else 'top'} edge")
        moves.append(f"{_mm(dy)} {'up' if dy < 0 else 'down'}")
    warning = (f"This job went {' and '.join(past)}, so it was moved {' and '.join(moves)} "
               "to fit. It's OK to cut, but please fix the file.")
    return FitResult(moved, dx, dy, warning, size=(w, h))
