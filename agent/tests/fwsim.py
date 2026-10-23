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


@dataclass
class RasterLine:
    x_from: float
    x_to: float
    y: float
    pixel_width: float
    data: bytes = b""  # raw data bytes (128..255), in travel order

    @property
    def direction(self) -> int:
        return 1 if self.x_to > self.x_from else -1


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
                out.rasters.append(RasterLine(pos[0], target[0], target[1], pw))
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
    if ideal:
        length = abs(line.x_to - line.x_from)
        n = min(math.ceil(length / line.pixel_width - 1e-9), len(line.data))
        out = []
        for k in range(n):
            xa = line.x_from + line.direction * k * line.pixel_width
            xb = line.x_from + line.direction * (k + 1) * line.pixel_width
            out.append((min(xa, xb), max(xa, xb), line.data[k]))
        return out
    s0 = round(line.x_from * X_STEPS_PER_MM)
    s1 = round(line.x_to * X_STEPS_PER_MM)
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
        xa = (s0 + line.direction * a) / X_STEPS_PER_MM
        xb = (s0 + line.direction * b) / X_STEPS_PER_MM
        out.append((min(xa, xb), max(xa, xb), line.data[k]))
    return out


def pixel_centers(line: RasterLine, ideal: bool = False) -> dict[int, float]:
    """data byte -> centre x of the pixel that burned it (bytes must be unique per row)."""
    return {v: (lo + hi) / 2 for lo, hi, v in pixel_intervals(line, ideal)}
