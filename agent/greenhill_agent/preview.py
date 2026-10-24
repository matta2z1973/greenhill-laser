"""SVG pictures of a greenhill-job for the kiosk: queue thumbnails and the bed overlay.

Drawn straight from the job file, so it works for every job source and for jobs queued
before the web app saved thumbnails. Colours follow the editor: cut red, score blue,
engrave black.
"""

from __future__ import annotations

from html import escape
from typing import Any, Iterable

COLORS = {"cut": "#e53935", "score": "#1e88e5", "engrave-fill": "#222"}
# brighter set for the kiosk's dark bed map
BED_COLORS = {"cut": "#ff6b6b", "score": "#64b5f6", "engrave-fill": "#e8ecf1"}


def _num(v: float) -> str:
    return f"{v:.2f}".rstrip("0").rstrip(".")


def _path(lines: Iterable[Iterable[Iterable[float]]]) -> str:
    d = []
    for line in lines:
        pts = [f"{_num(p[0])} {_num(p[1])}" for p in line]
        if pts:
            d.append("M" + "L".join(pts))
    return "".join(d)


def job_bounds(job: dict[str, Any]) -> tuple[float, float, float, float] | None:
    xs: list[float] = []
    ys: list[float] = []
    for p in job.get("passes", []):
        for line in p.get("polylines", []):
            xs += [q[0] for q in line]
            ys += [q[1] for q in line]
        for poly in p.get("polygons", []):
            for ring in poly:
                xs += [q[0] for q in ring]
                ys += [q[1] for q in ring]
        for im in p.get("images", []):
            xs += [im["x"], im["x"] + im["width"]]
            ys += [im["y"], im["y"] + im["height"]]
    if not xs:
        return None
    return min(xs), min(ys), max(xs), max(ys)


def _body(job: dict[str, Any], stroke: float, colors: dict[str, str]) -> str:
    out = []
    for p in job.get("passes", []):
        color = colors.get(p.get("type", ""), "#888")
        if p.get("type") == "engrave-image":
            for im in p.get("images", []):
                out.append(f'<image href="{escape(im.get("data", ""), quote=True)}" x="{_num(im["x"])}" '
                           f'y="{_num(im["y"])}" width="{_num(im["width"])}" height="{_num(im["height"])}" '
                           'preserveAspectRatio="none"/>')
        elif p.get("type") == "engrave-fill":
            rings = [ring for poly in p.get("polygons", []) for ring in poly]
            out.append(f'<path d="{_path(rings)}" fill="{color}" fill-opacity=".75" fill-rule="evenodd"/>')
        else:
            out.append(f'<path d="{_path(p.get("polylines", []))}" fill="none" stroke="{color}" '
                       f'stroke-width="{_num(stroke)}" stroke-linejoin="round"/>')
    return "".join(out)


def thumbnail_svg(job: dict[str, Any]) -> str:
    """The job cropped to its own bounds, on white."""
    b = job_bounds(job) or (0.0, 0.0, 10.0, 10.0)
    w, h = max(b[2] - b[0], 1.0), max(b[3] - b[1], 1.0)
    pad = max(w, h) * 0.04
    x, y, w, h = b[0] - pad, b[1] - pad, w + 2 * pad, h + 2 * pad
    # pixel size so <img> has an intrinsic size (a bare viewBox renders 0 wide there)
    k = 600 / max(w, h)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{_num(w * k)}" height="{_num(h * k)}" '
            f'viewBox="{_num(x)} {_num(y)} {_num(w)} {_num(h)}">'
            f'<rect x="{_num(x)}" y="{_num(y)}" width="{_num(w)}" height="{_num(h)}" fill="#fff"/>'
            f'{_body(job, max(w, h) / 120, COLORS)}</svg>')


def bed_svg(job: dict[str, Any], bed_width: float, bed_height: float) -> str:
    """The job at its real place on the bed (transparent background), for the kiosk's bed map."""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {_num(bed_width)} {_num(bed_height)}">'
            f'{_body(job, 2.5, BED_COLORS)}</svg>')
