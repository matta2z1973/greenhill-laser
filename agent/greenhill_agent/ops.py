"""Machine-neutral operations: what the compiler emits and a driver encodes.

Keeping this layer separate from the Driveboard byte encoding is what lets a future
GRBL driver reuse the compiler: it only needs its own ``encode`` for these ops.
The op set deliberately mirrors the old driveboard.py API calls one-to-one so the
Driveboard encoding stays byte-identical to the old app.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Union


@dataclass(frozen=True)
class SetFeedrate:
    rate: float  # mm/min


@dataclass(frozen=True)
class SetIntensity:
    percent: float  # 0..100


@dataclass(frozen=True)
class SetPixelWidth:
    width: float  # mm per raster pixel along x


@dataclass(frozen=True)
class Absolute:
    pass


@dataclass(frozen=True)
class Move:
    """Straight line at the current feedrate/intensity. None = axis not sent."""

    x: float | None = None
    y: float | None = None
    z: float | None = None


@dataclass(frozen=True)
class RasterMove:
    """Raster line: intensity per pixel comes from the RasterData that follows."""

    x: float
    y: float
    z: float = 0.0


@dataclass(frozen=True)
class RasterData:
    """Pixels for the preceding RasterMove, in travel order. 0 = black = full power."""

    pixels: bytes


@dataclass(frozen=True)
class AirAssist:
    on: bool


@dataclass(frozen=True)
class Homing:
    pass


Op = Union[SetFeedrate, SetIntensity, SetPixelWidth, Absolute, Move, RasterMove,
           RasterData, AirAssist, Homing]
