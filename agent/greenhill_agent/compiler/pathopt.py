"""Greedy polyline ordering by seek distance, optionally cutting insides first.

Port of `sort_by_seektime` from driveboardapp backend/jobimport/pathoptimizer.py and
the pure-Python kd-tree it uses (jobimport/kdtree.py, (c) 2013 Michel J. Anders,
GPL v2+). The tree is ported as-is rather than replaced with a brute-force search
because its tie-breaking (an ancestor node wins an equal-distance tie) decides
whether closed shapes get reversed, and the golden tests require the same order.
"""

from __future__ import annotations

from typing import Any, Sequence

Point = Sequence[float]


class _Rect:
    """Axis-aligned bounding box of a subtree."""

    __slots__ = ("min", "max")

    def __init__(self, pos: Point) -> None:
        self.min = [pos[0], pos[1]]
        self.max = [pos[0], pos[1]]

    def extend(self, pos: Point) -> None:
        for i in range(2):
            if pos[i] < self.min[i]:
                self.min[i] = pos[i]
            elif pos[i] > self.max[i]:
                self.max[i] = pos[i]

    def distance_squared(self, pos: Point) -> float:
        result = 0.0
        for i in range(2):
            if pos[i] < self.min[i]:
                result += (pos[i] - self.min[i]) ** 2
            elif pos[i] > self.max[i]:
                result += (pos[i] - self.max[i]) ** 2
        return result


class _Node:
    __slots__ = ("pos", "data", "left", "right", "dir", "rect")

    def __init__(self, pos: Point, data: Any) -> None:
        self.pos = (pos[0], pos[1])
        self.data = data
        self.left: _Node | None = None
        self.right: _Node | None = None
        self.dir = 0
        self.rect = _Rect(pos)

    def distance_squared(self, pos: Point) -> float:
        return (self.pos[0] - pos[0]) ** 2 + (self.pos[1] - pos[1]) ** 2


class KDTree:
    """2-d tree with nearest-neighbour search that can skip consumed (data=None) nodes."""

    def __init__(self) -> None:
        self.root: _Node | None = None

    def insert(self, pos: Point, data: Any) -> None:
        new = _Node(pos, data)
        if self.root is None:
            self.root = new
            return
        node = self.root
        while True:
            if pos[node.dir] < node.pos[node.dir]:
                if node.left is None:
                    node.left = new
                    break
                node.rect.extend(pos)
                node = node.left
            else:
                if node.right is None:
                    node.right = new
                    break
                node.rect.extend(pos)
                node = node.right
        node.rect.extend(pos)
        new.dir = (node.dir + 1) % 2

    def _nearest(self, node: _Node, pos: Point) -> tuple[_Node | None, float | None]:
        d = pos[node.dir] - node.pos[node.dir]
        result: _Node | None = node
        distsq: float | None = None
        if node.data is None:
            result = None
        else:
            distsq = node.distance_squared(pos)
        if d <= 0:
            near, far = node.left, node.right
        else:
            near, far = node.right, node.left
        if near is not None:
            nn, nd = self._nearest(near, pos)
            if result is None or (nd is not None and nd < distsq):  # type: ignore[operator]
                result, distsq = nn, nd
        if far is not None:
            if result is None or far.rect.distance_squared(pos) < distsq:  # type: ignore[operator]
                fn, fd = self._nearest(far, pos)
                if result is None or (fd is not None and fd < distsq):  # type: ignore[operator]
                    result, distsq = fn, fd
        return result, distsq

    def nearest(self, pos: Point) -> _Node | None:
        if self.root is None:
            return None
        return self._nearest(self.root, pos)[0]


def sort_by_seektime(polylines: list[list[Point]], start: Point = (0.0, 0.0),
                     inside_first: bool = False) -> list[list[Point]]:
    """Return polylines reordered (and some reversed) to shorten travel, greedily.

    Each polyline's start and end go into the tree; from the current position we
    jump to the nearest unused endpoint, reversing the polyline if that was its end.
    With inside_first, a closed outline only enters the tree once everything inside
    it is done, so parts don't drop or shift before their holes are cut. Without
    containment the result is identical to plain greedy. Inputs are not modified.
    """
    n = len(polylines)
    parent = containment_parents(polylines) if inside_first else [None] * n
    pending = [0] * n  # direct children not yet cut
    for p in parent:
        if p is not None:
            pending[p] += 1
    tree = KDTree()

    def add(i: int) -> None:
        tree.insert(polylines[i][0], (i, False))
        tree.insert(polylines[i][-1], (i, True))

    for i in range(n):
        if not pending[i]:
            add(i)
    out: list[list[Point]] = []
    used: set[int] = set()
    endpoint = start
    while True:
        node = tree.nearest(endpoint)
        if node is None:
            break
        i, rev = node.data
        node.data = None
        if i not in used:
            line = list(polylines[i])
            if rev:
                line.reverse()
            out.append(line)
            endpoint = line[-1]
            used.add(i)
            p = parent[i]
            if p is not None:
                pending[p] -= 1
                if not pending[p]:
                    add(p)
    return out


# ---------------------------------------------------------------- containment

_CLOSED_EPS = 1e-6
Box = tuple[float, float, float, float]  # xmin, ymin, xmax, ymax


def _is_closed(line: Sequence[Point]) -> bool:
    return (len(line) >= 4 and abs(line[0][0] - line[-1][0]) <= _CLOSED_EPS
            and abs(line[0][1] - line[-1][1]) <= _CLOSED_EPS)


def _bbox(line: Sequence[Point]) -> Box:
    xs = [p[0] for p in line]
    ys = [p[1] for p in line]
    return min(xs), min(ys), max(xs), max(ys)


def _area(ring: Sequence[Point]) -> float:
    """Unsigned shoelace area of a closed ring."""
    s = 0.0
    for a, b in zip(ring, ring[1:]):
        s += a[0] * b[1] - b[0] * a[1]
    return abs(s) / 2


class _Ring:
    """A closed ring for even-odd ray casting, its edges bucketed into horizontal bands so
    a cast against a detailed outline (a DXF circle has hundreds of edges) checks only
    the edges near the ray."""

    __slots__ = ("y0", "dy", "bands")

    def __init__(self, ring: Sequence[Point], box: Box) -> None:
        edges = list(zip(ring, ring[1:]))
        k = max(1, int(len(edges) ** 0.5))
        self.y0 = box[1]
        self.dy = max(box[3] - box[1], 1e-9) / k
        self.bands: list[list[tuple[Point, Point]]] = [[] for _ in range(k)]
        for a, b in edges:
            lo, hi = self._band(min(a[1], b[1])), self._band(max(a[1], b[1]))
            for j in range(lo, hi + 1):
                self.bands[j].append((a, b))

    def _band(self, y: float) -> int:
        return min(max(int((y - self.y0) / self.dy), 0), len(self.bands) - 1)

    def contains(self, pt: Point) -> bool:
        """Even-odd ray cast to +x. The half-open y test counts each crossing once."""
        x, y = pt[0], pt[1]
        hit = False
        for a, b in self.bands[self._band(y)]:
            if (a[1] > y) != (b[1] > y) and x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]):
                hit = not hit
        return hit


def _samples(line: Sequence[Point]) -> list[Point]:
    """Three points spread over the line. A majority vote over them keeps a shape that
    touches its outline at one vertex (where ray casting is a coin toss) counted inside."""
    a, b = line[0], line[1]
    mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    distinct = len(line) - 1 if _is_closed(line) else len(line)
    return [a, mid, line[distinct // 2] if distinct > 2 else line[-1]]


def _box_within(inner: Box, outer: Box) -> bool:
    return (inner[0] >= outer[0] and inner[1] >= outer[1]
            and inner[2] <= outer[2] and inner[3] <= outer[3])


def containment_parents(polylines: Sequence[Sequence[Point]]) -> list[int | None]:
    """For each polyline, the index of the smallest closed polyline it lies inside, or None.

    Nesting is a tree (part in hole in part): each shape waits only for its innermost
    container, which waits for its own, so everything inside is cut before the outline.
    Containers are found through a uniform grid over the bboxes: one must cover the cell
    of the inner shape's first vertex, so most pairs are never ray-cast. Only a strictly
    larger area can contain, which rules out cycles.

    Duplicate outlines (a copy pasted in place) are chained: each copy waits for the one
    before it, so the first cut of the outline can't free the part early.
    """
    n = len(polylines)
    boxes = [_bbox(line) for line in polylines]
    areas = [_area(line) if _is_closed(line) else 0.0 for line in polylines]
    parents: list[int | None] = [None] * n
    copies: dict[tuple[float, ...], list[int]] = {}
    for i in range(n):
        if areas[i] > 0:
            copies.setdefault(tuple(round(v, 6) for v in (*boxes[i], areas[i])), []).append(i)
    for group in copies.values():
        for a, b in zip(group, group[1:]):
            parents[a] = b
    # smallest first, so the first container that holds a shape is its innermost one; of a
    # group of copies only the first holds shapes (the rest wait on it through the chain)
    containers = sorted((g[0] for g in copies.values()), key=lambda i: areas[i])
    if not containers or n < 2:
        return parents

    x0 = min(b[0] for b in boxes)
    y0 = min(b[1] for b in boxes)
    w = max(max(b[2] for b in boxes) - x0, 1e-9)
    h = max(max(b[3] for b in boxes) - y0, 1e-9)
    g = max(1, min(128, int(n ** 0.5)))  # ~one shape per cell for an even spread

    def cell(x: float, y: float) -> tuple[int, int]:
        return min(int((x - x0) / w * g), g - 1), min(int((y - y0) / h * g), g - 1)

    grid: dict[tuple[int, int], list[int]] = {}
    for c in containers:
        (cx0, cy0), (cx1, cy1) = cell(boxes[c][0], boxes[c][1]), cell(boxes[c][2], boxes[c][3])
        for cx in range(cx0, cx1 + 1):
            for cy in range(cy0, cy1 + 1):
                grid.setdefault((cx, cy), []).append(c)

    rings: dict[int, _Ring] = {}
    for i, line in enumerate(polylines):
        if parents[i] is not None:
            continue  # a copy that waits on the next copy
        samples: list[Point] | None = None
        for c in grid.get(cell(line[0][0], line[0][1]), ()):
            if c == i or areas[c] <= areas[i] or not _box_within(boxes[i], boxes[c]):
                continue
            samples = samples or _samples(line)
            ring = rings.get(c)
            if ring is None:
                ring = rings[c] = _Ring(polylines[c], boxes[c])
            if ring.contains(samples[0]) + ring.contains(samples[1]) + ring.contains(samples[2]) >= 2:
                parents[i] = c
                break
    return parents
