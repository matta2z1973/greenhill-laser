"""Scanline spans for engrave-fill passes (replaces frontend/fills.js).

Differences from fills.js, all deliberate:
- Even-odd uses half-open edge ranges [ymin, ymax), so a scanline through a vertex
  counts the crossing exactly once (fills.js dropped both edges, which flipped the
  parity when a line hit a pass-through vertex). Horizontal edges never count.
- Scanlines sit at the centre of each pxsize band (ymin + pxsize/2, ...), like the
  image raster rows, instead of ymin + 0.001.
- Spans of all polygons in a pass are merged (union), so overlapping shapes don't
  cancel and the whole pass is swept once instead of once per shape.
"""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Sequence

Span = tuple[float, float]
Ring = Sequence[Sequence[float]]
Polygon = Sequence[Ring]


def scanline_ys(ymin: float, ymax: float, pxsize: float) -> list[float]:
    n = max(int(math.ceil((ymax - ymin) / pxsize - 1e-9)), 0)
    return [ymin + pxsize * (k + 0.5) for k in range(n)]


def _edges(poly: Polygon) -> list[tuple[float, float, float, float]]:
    """Non-horizontal edges (x0, y0, x1, y1) of all rings, rings closed implicitly."""
    out = []
    for ring in poly:
        n = len(ring)
        for i in range(n):
            x0, y0 = ring[i][0], ring[i][1]
            x1, y1 = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
            if y0 != y1:
                out.append((x0, y0, x1, y1))
    return out


def _merge(spans: list[Span]) -> list[Span]:
    spans.sort()
    out: list[Span] = []
    for a, b in spans:
        if out and a <= out[-1][1]:
            if b > out[-1][1]:
                out[-1] = (out[-1][0], b)
        else:
            out.append((a, b))
    return out


def transpose_polygons(polygons: Sequence[Polygon]) -> list[list[list[list[float]]]]:
    """Swap x and y, so vertical scanlines can be computed as horizontal ones."""
    return [[[[pt[1], pt[0]] for pt in ring] for ring in poly] for poly in polygons]


def fill_spans(polygons: Sequence[Polygon], pxsize: float) -> list[tuple[float, list[Span]]]:
    """Return [(y, [(x_start, x_end), ...]), ...] for every scanline with something to fill.

    Spans are sorted left to right, non-overlapping and non-empty.
    """
    if not polygons:
        return []
    ys_all = [pt[1] for poly in polygons for ring in poly for pt in ring]
    y0 = min(ys_all)
    ys = scanline_ys(y0, max(ys_all), pxsize)
    if not ys:
        return []
    # Bucket each edge's crossings by scanline index so cost scales with the output,
    # not lines x edges (fills of text have thousands of edges).
    crossings: dict[int, dict[int, list[float]]] = defaultdict(lambda: defaultdict(list))
    for pi, poly in enumerate(polygons):
        for x0, ya, x1, yb in _edges(poly):
            lo, hi = (ya, yb) if ya < yb else (yb, ya)
            k0 = max(int(math.floor((lo - y0) / pxsize - 0.5)), 0)
            k1 = min(int(math.ceil((hi - y0) / pxsize - 0.5)), len(ys) - 1)
            slope = (x1 - x0) / (yb - ya)
            for k in range(k0, k1 + 1):
                y = ys[k]
                if lo <= y < hi:  # half-open: each vertex counted once
                    crossings[k][pi].append(x0 + (y - ya) * slope)
    result: list[tuple[float, list[Span]]] = []
    for k in sorted(crossings):
        spans: list[Span] = []
        for xs in crossings[k].values():
            xs.sort()
            for i in range(0, len(xs) - 1, 2):
                if xs[i + 1] > xs[i]:
                    spans.append((xs[i], xs[i + 1]))
        merged = _merge(spans)
        if merged:
            result.append((ys[k], merged))
    return result
