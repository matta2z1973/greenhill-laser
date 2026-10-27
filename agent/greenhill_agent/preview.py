"""SVG pictures of a greenhill-job for the kiosk: queue thumbnails and the bed overlay.

Drawn straight from the job file, so it works for every job source and for jobs queued
before the web app saved thumbnails. Each pass is drawn in its design colour, which the editor
writes into the pass label ("Cut – Black", "Raster – Cyan (#00AEEF)"); passes without one
fall back to cut red, score blue, engrave black.
"""

from __future__ import annotations

import re
from html import escape
from typing import Any, Iterable

COLORS = {"cut": "#e53935", "score": "#1e88e5", "engrave-fill": "#222"}
# brighter set for the kiosk's dark bed map
BED_COLORS = {"cut": "#ff6b6b", "score": "#64b5f6", "engrave-fill": "#e8ecf1"}


# the editor's colour names (web/lib/import/color.ts BASIC): "Cut – Red" is exactly #FF0000
NAMED_COLORS = {
    "black": "#000000", "white": "#FFFFFF", "gray": "#808080", "red": "#FF0000",
    "orange": "#FFA500", "yellow": "#FFFF00", "green": "#00A000", "cyan": "#00FFFF",
    "blue": "#0000FF", "purple": "#800080", "magenta": "#FF00FF", "pink": "#FFC0CB",
    "brown": "#8B4513",
}
_HEX = re.compile(r"#[0-9a-fA-F]{6}")


def label_color(label: str | None) -> str | None:
    """The design colour a pass label names: "Cut – Red", "Cut – Purple (#1C008C)",
    "Score – #12AB34". None for labels without one (e.g. an image's file name)."""
    tail = " – ".join((label or "").split(" – ")[1:]).strip()
    if not tail:
        return None
    m = re.search(r"\((#[0-9a-fA-F]{6})\)\s*$", tail)
    if m:
        return m.group(1).upper()
    if _HEX.fullmatch(tail):
        return tail.upper()
    return NAMED_COLORS.get(tail.lower())


def _brightness(hex_color: str) -> float:
    """Perceived brightness 0..1 (HSP): pure red ~0.55, blue ~0.34, black 0, white 1."""
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return (0.299 * r * r + 0.587 * g * g + 0.114 * b * b) ** 0.5


def _mix(hex_color: str, toward: int, t: float) -> str:
    rgb = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    return "#" + "".join(f"{round(c + (toward - c) * t):02X}" for c in rgb)


def _on_white(c: str) -> str:
    """Thumbnails are on white: darken colours that would vanish (white, yellow)."""
    return _mix(c, 0, 0.45) if _brightness(c) > 0.85 else c


def _on_dark(c: str) -> str:
    """The bed map is dark: lighten dark colours (black, navy) but keep them apart."""
    return _mix(c, 255, 0.6) if _brightness(c) < 0.4 else c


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


def _body(job: dict[str, Any], stroke: float, colors: dict[str, str], adjust) -> str:  # type: ignore[no-untyped-def]
    out = []
    for p in job.get("passes", []):
        named = label_color(p.get("label"))
        color = adjust(named) if named else colors.get(p.get("type", ""), "#888")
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
            f'{_body(job, max(w, h) / 120, COLORS, _on_white)}</svg>')


def bed_svg(job: dict[str, Any], bed_width: float, bed_height: float) -> str:
    """The job at its real place on the bed (transparent background), for the kiosk's bed map."""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {_num(bed_width)} {_num(bed_height)}">'
            f'{_body(job, 2.5, BED_COLORS, _on_dark)}</svg>')
