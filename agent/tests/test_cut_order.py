"""Inside-first cut order (pass field "insideFirst"): holes and inner parts are cut before
the outline around them, so nothing drops or shifts before its insides are done."""

from __future__ import annotations

import copy
import random
import time
from typing import Any

import pytest

from greenhill_agent import ops
from greenhill_agent.compiler import JobValidationError, compile_job
from greenhill_agent.compiler.pathopt import containment_parents, sort_by_seektime
from greenhill_agent.profile import MachineProfile

PROFILE = MachineProfile()


def sq(x: float, y: float, s: float) -> list[list[float]]:
    return [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]


def key(line: list) -> tuple:  # type: ignore[type-arg]
    """Identify a polyline whatever direction it was emitted in."""
    return tuple(sorted(map(tuple, line)))


def order(out: list, lines: list) -> list[int]:  # type: ignore[type-arg]
    index = {key(line): i for i, line in enumerate(lines)}
    return [index[key(line)] for line in out]


def test_nested_hole_part_frame() -> None:
    # frame (0) holds a part (1) whose hole (2) holds a small part (3); the frame is nearest
    # the origin, so plain greedy would cut it first
    lines = [sq(0, 0, 100), sq(20, 20, 60), sq(40, 40, 20), sq(45, 45, 10)]
    assert containment_parents(lines) == [None, 0, 1, 2]
    assert order(sort_by_seektime(copy.deepcopy(lines), inside_first=True), lines) == [3, 2, 1, 0]
    assert order(sort_by_seektime(copy.deepcopy(lines)), lines)[0] == 0


def test_open_line_inside_closed_loop() -> None:
    loop = sq(0, 0, 50)
    slit = [[10, 25], [40, 25]]
    lines = [loop, slit]
    assert containment_parents(lines) == [None, 0]
    out = sort_by_seektime(copy.deepcopy(lines), inside_first=True)
    assert order(out, lines) == [1, 0]
    assert out[0] == slit  # nearer end first: (10, 25) before (40, 25)


def test_two_parts_with_holes() -> None:
    a, b = sq(0, 0, 40), sq(200, 0, 40)
    lines = [a, sq(5, 5, 10), sq(25, 25, 10), b, sq(205, 5, 10), sq(225, 25, 10)]
    got = order(sort_by_seektime(copy.deepcopy(lines), inside_first=True), lines)
    assert got.index(0) > max(got.index(1), got.index(2))
    assert got.index(3) > max(got.index(4), got.index(5))
    # nearest-next still holds: finish part a before travelling to part b
    assert got[:3] in ([1, 2, 0], [2, 1, 0])


def test_touching_hole_still_counts_as_inside() -> None:
    # a hole whose corner sits on the outline: one sample on the boundary, the rest inside
    outline = [[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]]
    hole = [[0, 0], [10, 5], [5, 10], [0, 0]]
    assert containment_parents([outline, hole]) == [None, 0]


def test_duplicate_outlines_both_wait_for_the_hole() -> None:
    # a part pasted twice in place (one copy reversed), inside a frame
    part = sq(0, 0, 10)
    lines = [part, sq(2, 2, 3), part[::-1], sq(-5, -5, 30)]
    assert containment_parents(lines) == [2, 0, 3, None]
    out = sort_by_seektime(copy.deepcopy(lines), inside_first=True)
    assert order(out, lines)[0] == 1 and order(out, lines)[-1] == 3


def test_no_containment_matches_plain_greedy() -> None:
    rng = random.Random(7)
    lines = []
    for _ in range(300):
        x, y = rng.uniform(0, 1000), rng.uniform(0, 500)
        if rng.random() < 0.5:
            lines.append(sq(x, y, 5))
        else:
            lines.append([[x, y], [x + rng.uniform(-8, 8), y + rng.uniform(-8, 8)]])
    assert all(p is None for p in containment_parents(lines))
    start = (12.0, 34.0)
    assert sort_by_seektime(copy.deepcopy(lines), start, inside_first=True) == sort_by_seektime(lines, start)


def test_many_small_squares_are_fast() -> None:
    # 2000 holes in a grid, all inside one sheet outline
    lines = [sq(1 + (i % 50) * 20, 1 + (i // 50) * 12, 8) for i in range(2000)]
    lines.append(sq(0, 0, 1010))
    t = time.perf_counter()
    out = sort_by_seektime(lines, inside_first=True)
    assert time.perf_counter() - t < 3.0
    assert len(out) == 2001 and key(out[-1]) == key(lines[-1])


# ---------------------------------------------------------------- job field

def job(**kw: Any) -> dict[str, Any]:
    ps = {"type": "cut", "speed": 600, "power": 80, "polylines": [sq(10, 10, 100), sq(50, 50, 20)], **kw}
    return {"format": "greenhill-job", "version": 1, "name": "t", "passes": [ps]}


def first_seek(job_: dict[str, Any]) -> tuple[float | None, float | None]:
    moves = [o for o in compile_job(job_, PROFILE).ops if isinstance(o, ops.Move)]
    return moves[0].x, moves[0].y


def test_job_field_turns_it_on() -> None:
    assert first_seek(job()) == (10, 10)  # default: outline first, as the old app did
    assert first_seek(job(insideFirst=False)) == (10, 10)
    assert first_seek(job(insideFirst=True)) == (50, 50)


def test_job_field_must_be_boolean() -> None:
    with pytest.raises(JobValidationError, match="insideFirst"):
        compile_job(job(insideFirst="yes"), PROFILE)
