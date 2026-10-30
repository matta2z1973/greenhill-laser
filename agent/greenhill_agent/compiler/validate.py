"""Validation of `greenhill-job` v1 dicts (docs/job-format.md, "Validation (agent)").

Collects every problem it finds (up to a cap) so the student sees them all at once,
with a location like ``pass 2 (cut "red"), polyline 4, point 7``.
"""

from __future__ import annotations

import math
from typing import Any

PASS_TYPES = ("cut", "score", "engrave-fill", "engrave-image")
RASTER_DIRECTIONS = ("horizontal", "vertical")
MAX_ERRORS = 20
_EPS = 1e-6  # tolerate float noise at the bed edge (e.g. 1220.0000000001)


class JobValidationError(ValueError):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        msg = "Invalid job:\n" + "\n".join(f"- {e}" for e in errors)
        super().__init__(msg)


class _Errors:
    def __init__(self) -> None:
        self.items: list[str] = []

    def add(self, msg: str) -> None:
        if len(self.items) < MAX_ERRORS:
            self.items.append(msg)
        elif len(self.items) == MAX_ERRORS:
            self.items.append("... more problems not shown")

    @property
    def full(self) -> bool:
        return len(self.items) > MAX_ERRORS


def _is_num(v: Any) -> bool:
    # bool is an int subclass in Python; JSON true is never a valid number here
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _fmt(v: float) -> str:
    return f"{v:g}"


def _pass_name(i: int, ps: Any) -> str:
    if isinstance(ps, dict):
        t = ps.get("type")
        label = ps.get("label")
        desc = f"{t}" if isinstance(t, str) else "?"
        if isinstance(label, str) and label:
            desc += f' "{label}"'
        return f"pass {i + 1} ({desc})"
    return f"pass {i + 1}"


def _check_point(pt: Any, where: str, bed: tuple[float, float], err: _Errors) -> None:
    if not (isinstance(pt, list) and len(pt) == 2 and _is_num(pt[0]) and _is_num(pt[1])):
        err.add(f"{where}: expected a point [x, y] of two numbers, got {pt!r:.60}")
        return
    x, y = pt
    if not (-_EPS <= x <= bed[0] + _EPS and -_EPS <= y <= bed[1] + _EPS):
        err.add(f"{where}: point ({_fmt(x)}, {_fmt(y)}) is outside the bed "
                f"({_fmt(bed[0])} x {_fmt(bed[1])} mm)")


def validate_job(job: Any, bed_width: float, bed_height: float) -> None:
    """Raise JobValidationError listing every problem; return None if the job is OK."""
    bed = (bed_width, bed_height)
    err = _Errors()
    if not isinstance(job, dict):
        raise JobValidationError(["job must be a JSON object"])
    if job.get("format") != "greenhill-job":
        err.add(f'"format" must be "greenhill-job" (got {job.get("format")!r})')
    if job.get("version") != 1 or isinstance(job.get("version"), bool):
        err.add(f'unsupported "version" {job.get("version")!r} (this agent reads version 1)')
    if err.items:  # wrong format: the rest would only be noise
        raise JobValidationError(err.items)

    if not isinstance(job.get("name"), str):
        err.add('missing "name" (string)')
    if "airAssist" in job and not isinstance(job["airAssist"], bool):
        err.add('"airAssist" must be true or false')
    passes = job.get("passes")
    if not isinstance(passes, list):
        err.add('missing "passes" (list)')
        raise JobValidationError(err.items)
    if not passes:
        err.add("job has no passes")

    for i, ps in enumerate(passes):
        if err.full:
            break
        name = _pass_name(i, ps)
        if not isinstance(ps, dict):
            err.add(f"{name}: must be an object")
            continue
        ptype = ps.get("type")
        if ptype not in PASS_TYPES:
            err.add(f"{name}: unknown type {ptype!r} (expected one of {', '.join(PASS_TYPES)})")
            continue
        if "speed" not in ps:
            err.add(f'{name}: missing "speed"')
        elif not _is_num(ps["speed"]) or ps["speed"] <= 0:
            err.add(f'{name}: "speed" must be a number > 0 (got {ps["speed"]!r})')
        if "power" not in ps:
            err.add(f'{name}: missing "power"')
        elif not _is_num(ps["power"]) or not 0 <= ps["power"] <= 100:
            err.add(f'{name}: "power" must be between 0 and 100 (got {ps["power"]!r})')
        if "repeat" in ps:
            r = ps["repeat"]
            if not (isinstance(r, int) and not isinstance(r, bool) and r >= 1):
                err.add(f'{name}: "repeat" must be a whole number >= 1 (got {r!r})')
        if "label" in ps and not isinstance(ps["label"], str):
            err.add(f'{name}: "label" must be a string')
        if ptype in ("engrave-fill", "engrave-image"):
            if "direction" in ps and ps["direction"] not in RASTER_DIRECTIONS:
                err.add(f'{name}: "direction" must be "horizontal" or "vertical" '
                        f'(got {ps["direction"]!r})')
            if "bidirectional" in ps and not isinstance(ps["bidirectional"], bool):
                err.add(f'{name}: "bidirectional" must be true or false (got {ps["bidirectional"]!r})')
            if "pxsize" not in ps:
                err.add(f'{name}: missing "pxsize"')
            elif not _is_num(ps["pxsize"]) or ps["pxsize"] <= 0:
                err.add(f'{name}: "pxsize" must be a number > 0 (got {ps["pxsize"]!r})')

        if ptype in ("cut", "score"):
            if "insideFirst" in ps and not isinstance(ps["insideFirst"], bool):
                err.add(f'{name}: "insideFirst" must be true or false (got {ps["insideFirst"]!r})')
            _check_polylines(ps, name, bed, err)
        elif ptype == "engrave-fill":
            _check_polygons(ps, name, bed, err)
        else:
            _check_images(ps, name, bed, err)

    if err.items:
        raise JobValidationError(err.items)


def _check_polylines(ps: dict, name: str, bed: tuple[float, float], err: _Errors) -> None:
    lines = ps.get("polylines")
    if not isinstance(lines, list):
        err.add(f'{name}: missing "polylines" (list)')
        return
    for j, line in enumerate(lines):
        if err.full:
            return
        where = f"{name}, polyline {j + 1}"
        if not isinstance(line, list) or len(line) < 2:
            err.add(f"{where}: needs at least 2 points")
            continue
        for k, pt in enumerate(line):
            _check_point(pt, f"{where}, point {k + 1}", bed, err)


def _check_polygons(ps: dict, name: str, bed: tuple[float, float], err: _Errors) -> None:
    polys = ps.get("polygons")
    if not isinstance(polys, list):
        err.add(f'{name}: missing "polygons" (list)')
        return
    for j, poly in enumerate(polys):
        if err.full:
            return
        if not isinstance(poly, list) or not poly:
            err.add(f"{name}, polygon {j + 1}: must be a non-empty list of rings")
            continue
        for r, ring in enumerate(poly):
            where = f"{name}, polygon {j + 1}, ring {r + 1}"
            if not isinstance(ring, list) or len(ring) < 3:
                err.add(f"{where}: a ring needs at least 3 points")
                continue
            for k, pt in enumerate(ring):
                _check_point(pt, f"{where}, point {k + 1}", bed, err)


def _check_images(ps: dict, name: str, bed: tuple[float, float], err: _Errors) -> None:
    images = ps.get("images")
    if not isinstance(images, list):
        err.add(f'{name}: missing "images" (list)')
        return
    for j, img in enumerate(images):
        where = f"{name}, image {j + 1}"
        if not isinstance(img, dict):
            err.add(f"{where}: must be an object")
            continue
        data = img.get("data")
        if not (isinstance(data, str) and data.startswith("data:image/") and "," in data):
            err.add(f'{where}: "data" must be a data:image/...;base64 URL')
        missing = [k for k in ("x", "y", "width", "height") if not _is_num(img.get(k))]
        if missing:
            err.add(f"{where}: missing or non-numeric {', '.join(missing)}")
            continue
        x, y, w, h = img["x"], img["y"], img["width"], img["height"]
        if w <= 0 or h <= 0:
            err.add(f"{where}: width and height must be > 0")
            continue
        if x < -_EPS or y < -_EPS or x + w > bed[0] + _EPS or y + h > bed[1] + _EPS:
            err.add(f"{where}: image ({_fmt(x)}, {_fmt(y)}) to ({_fmt(x + w)}, {_fmt(y + h)}) "
                    f"is outside the bed ({_fmt(bed[0])} x {_fmt(bed[1])} mm)")
