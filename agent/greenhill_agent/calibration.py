"""The measured bed ("Initialize bed" at the kiosk), kept in agent/calibration.local.json.

The firmware has no soft limits, and the nominal 1220 x 610 mm in the profile is only
roughly where the X2/Y2 switches are. Initialize bed drives into them, and the
travel minus a small margin becomes the *effective bed* used for validation, jog/move
clamping, the fit check and the bed map. Without a calibration the profile bed is used.
The file is per machine, so it is git-ignored.
"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from .profile import AGENT_DIR

log = logging.getLogger(__name__)

CALIBRATION_FILE = AGENT_DIR / "calibration.local.json"
SAFETY_MARGIN_MM = 2.0  # keep jobs and jogs this far from the far switches


@dataclass(frozen=True)
class BedCalibration:
    width_mm: float  # effective bed = measured travel - margin
    height_mm: float
    measured_x_mm: float  # table origin to where the X2 switch tripped
    measured_y_mm: float
    margin_mm: float
    calibrated_at: str  # ISO 8601, UTC

    @classmethod
    def from_measurement(cls, travel_x: float, travel_y: float, when: datetime,
                         margin: float = SAFETY_MARGIN_MM) -> "BedCalibration":
        # round down to 0.1 mm so the effective edge never creeps toward the switch
        def eff(t: float) -> float:
            return math.floor((t - margin) * 10 + 1e-9) / 10
        return cls(eff(travel_x), eff(travel_y), round(travel_x, 3), round(travel_y, 3),
                   margin, when.isoformat())

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


class CalibrationStore:
    """Load/save a BedCalibration. path=None keeps it in memory only (tests, --simulate)."""

    def __init__(self, path: Path | None = CALIBRATION_FILE) -> None:
        self.path = path
        self._cal: BedCalibration | None = None
        if path is not None and path.exists():
            try:
                d = json.loads(path.read_text(encoding="utf-8"))
                cal = BedCalibration(**{k: d[k] for k in BedCalibration.__dataclass_fields__})
                if cal.width_mm > 0 and cal.height_mm > 0:
                    self._cal = cal
            except (OSError, ValueError, KeyError, TypeError) as e:
                log.error("ignoring unreadable %s: %s (using the profile bed)", path, e)

    @property
    def current(self) -> BedCalibration | None:
        return self._cal

    def save(self, cal: BedCalibration) -> None:
        self._cal = cal
        if self.path is not None:
            self.path.write_text(json.dumps(cal.to_dict(), indent=2) + "\n", encoding="utf-8")
