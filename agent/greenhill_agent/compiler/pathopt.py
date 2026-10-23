"""Greedy polyline ordering by seek distance.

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


def sort_by_seektime(polylines: list[list[Point]], start: Point = (0.0, 0.0)) -> list[list[Point]]:
    """Return polylines reordered (and some reversed) to shorten travel, greedily.

    Each polyline's start and end go into the tree; from the current position we
    jump to the nearest unused endpoint, reversing the polyline if that was its end.
    Inputs are not modified.
    """
    tree = KDTree()
    for i, line in enumerate(polylines):
        tree.insert(line[0], (i, False))
        tree.insert(line[-1], (i, True))
    out: list[list[Point]] = []
    used: set[int] = set()
    endpoint = start
    for _ in range(2 * len(polylines)):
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
    return out
