"""Test helper: interpret a host->firmware byte stream the way the firmware would.

Only what the raster tests need: absolute targets, pixel width, raster lines and the
data block that follows each one. Pixel placement follows stepper.c: a raster
block fires its first pixel on the first step of cruise (lead-ins mean we enter at
speed, so that is step 1), then one every `pixel_steps_x1024 / 1024` steps, while
the block is not finished; data left over at block end is discarded. Each pixel
burns from its firing step until the next pixel fires (or the block ends).
"""

from __future__ import annotations

import math

from dataclasses import dataclass, field

from greenhill_agent.driveboard import protocol as p

X_STEPS_PER_MM = 88.88888888  # firmware config.driveboardusb.h
Y_STEPS_PER_MM = 90.90909090


@dataclass
class RasterLine:
    x_from: float
    x_to: float
    y: float  # y at the end of the line (horizontal lines: their y)
    pixel_width: float  # as sent (PARAM_PIXEL_WIDTH)
    data: bytes = b""  # raw data bytes (128..255), in travel order
    y_from: float | None = None

    @property
    def axis(self) -> int:
        """0 for lines along x, 1 for lines along y (the firmware's dominant axis)."""
        dy = 0.0 if self.y_from is None else abs(self.y - self.y_from)
        return 1 if dy > abs(self.x_to - self.x_from) else 0

    @property
    def start(self) -> float:
        return self.x_from if self.axis == 0 else float(self.y_from)  # type: ignore[arg-type]

    @property
    def end(self) -> float:
        return self.x_to if self.axis == 0 else self.y

    @property
    def across(self) -> float:
        """Where the line sits across its direction: y for horizontal, x for vertical."""
        return self.y if self.axis == 0 else self.x_to

    @property
    def direction(self) -> int:
        return 1 if self.end > self.start else -1


@dataclass
class Stream:
    rasters: list[RasterLine] = field(default_factory=list)
    # (start index, end index) of every raster data block in the byte stream
    data_spans: list[tuple[int, int]] = field(default_factory=list)


def parse(data: bytes) -> Stream:
    out = Stream()
    pos = [0.0, 0.0]
    target = [0.0, 0.0]
    pw = 0.0
    pdata: list[int] = []
    i = 0
    while i < len(data):
        b = data[i]
        if b == p.CMD_RASTER_DATA_START:
            end = data.index(bytes((p.CMD_RASTER_DATA_END,)), i)
            out.data_spans.append((i + 1, end))
            # data belongs to the most recent raster line without data
            for r in reversed(out.rasters):
                if not r.data:
                    r.data = bytes(data[i + 1:end])
                    break
            i = end + 1
            continue
        if b > 127:
            pdata.append(b)
        else:
            if len(pdata) == 4:
                v = p.decode_number(pdata)
                if b == p.PARAM_TARGET_X:
                    target[0] = v
                elif b == p.PARAM_TARGET_Y:
                    target[1] = v
                elif b == p.PARAM_PIXEL_WIDTH:
                    pw = v
            if b == p.CMD_LINE:
                pos = list(target)
            elif b == p.CMD_RASTER:
                out.rasters.append(RasterLine(pos[0], target[0], target[1], pw, y_from=pos[1]))
                pos = list(target)
            pdata = []
        i += 1
    return out


def pixel_intervals(line: RasterLine, ideal: bool = False) -> list[tuple[float, float, int]]:
    """[(x_lo, x_hi, data_byte), ...] for every pixel the firmware actually burns.

    ideal=True: continuous model, pixel k burns [start + k*pw, start + (k+1)*pw) in
    the direction of travel for every k*pw < length. ideal=False: step-accurate
    model of stepper.c, where each pixel fires on the first whole step at or past
    its boundary (starting at step 1), so pixels lag 1-2 steps behind the ideal
    position in the direction of travel.
    """
    # planner.c: pixel_steps_x1024 = lround(pixel_width*CONFIG_X_STEPS_PER_MM*1024), whatever
    # the line's axis; the steps counted are the dominant axis's. So on a Y line a pixel
    # is pixel_width * X/Y mm long.
    spm = X_STEPS_PER_MM if line.axis == 0 else Y_STEPS_PER_MM
    if ideal:
        pw = line.pixel_width * X_STEPS_PER_MM / spm
        length = abs(line.end - line.start)
        n = min(math.ceil(length / pw - 1e-9), len(line.data))
        out = []
        for k in range(n):
            xa = line.start + line.direction * k * pw
            xb = line.start + line.direction * (k + 1) * pw
            out.append((min(xa, xb), max(xa, xb), line.data[k]))
        return out
    s0 = round(line.start * spm)
    s1 = round(line.end * spm)
    count = abs(s1 - s0)
    step_px = round(line.pixel_width * X_STEPS_PER_MM * 1024)
    fire_steps: list[int] = []
    next_at = 0
    for step in range(1, count):  # step == count: block finished, no pixel
        if next_at == 0:
            next_at = step << 10
        if (step << 10) >= next_at:
            next_at += step_px
            fire_steps.append(step)
    n = min(len(fire_steps), len(line.data))  # underrun would fire 128 (= off)
    out = []
    for k in range(n):
        a = fire_steps[k]
        b = fire_steps[k + 1] if k + 1 < len(fire_steps) else count
        xa = (s0 + line.direction * a) / spm
        xb = (s0 + line.direction * b) / spm
        out.append((min(xa, xb), max(xa, xb), line.data[k]))
    return out


def pixel_centers(line: RasterLine, ideal: bool = False) -> dict[int, float]:
    """data byte -> centre (along the line) of the pixel that burned it (bytes must be
    unique per row)."""
    return {v: (lo + hi) / 2 for lo, hi, v in pixel_intervals(line, ideal)}
