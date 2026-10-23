"""Travel / time / bounds estimate for a compiled op list (for --dry-run and the kiosk).

Time is distance / feedrate per move: acceleration is ignored, so treat it as a
lower bound. Raster jobs with short rows will run noticeably longer.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .. import ops


@dataclass
class Bounds:
    xmin: float = math.inf
    ymin: float = math.inf
    xmax: float = -math.inf
    ymax: float = -math.inf

    def add(self, x: float, y: float) -> None:
        self.xmin, self.xmax = min(self.xmin, x), max(self.xmax, x)
        self.ymin, self.ymax = min(self.ymin, y), max(self.ymax, y)

    @property
    def empty(self) -> bool:
        return self.xmin > self.xmax

    def as_list(self) -> list[float] | None:
        return None if self.empty else [round(v, 3) for v in (self.xmin, self.ymin, self.xmax, self.ymax)]


@dataclass
class JobStats:
    travel_mm: float = 0.0  # laser off
    laser_mm: float = 0.0  # laser on (vector at power > 0, or raster lines)
    seconds: float = 0.0
    laser_bounds: Bounds = None  # type: ignore[assignment]
    motion_bounds: Bounds = None  # type: ignore[assignment]
    raster_bytes: int = 0


def estimate(op_list: list[ops.Op], start: tuple[float, float] = (0.0, 0.0)) -> JobStats:
    st = JobStats(laser_bounds=Bounds(), motion_bounds=Bounds())
    x, y = start
    feed = 6000.0
    power = 0.0
    for op in op_list:
        if isinstance(op, ops.SetFeedrate):
            feed = op.rate
        elif isinstance(op, ops.SetIntensity):
            power = op.percent
        elif isinstance(op, ops.RasterData):
            st.raster_bytes += len(op.pixels)
        elif isinstance(op, (ops.Move, ops.RasterMove)):
            nx = x if op.x is None else op.x
            ny = y if op.y is None else op.y
            dist = math.hypot(nx - x, ny - y)
            st.seconds += dist / feed * 60 if feed > 0 else 0
            st.motion_bounds.add(nx, ny)
            if isinstance(op, ops.RasterMove) or power > 0:
                st.laser_mm += dist
                st.laser_bounds.add(x, y)
                st.laser_bounds.add(nx, ny)
            else:
                st.travel_mm += dist
            x, y = nx, ny
    return st


def format_duration(seconds: float) -> str:
    s = int(round(seconds))
    h, rem = divmod(s, 3600)
    m, s = divmod(rem, 60)
    return f"{h}h {m:02d}m {s:02d}s" if h else f"{m}m {s:02d}s"
