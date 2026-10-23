"""Machine profile: bed size, speeds, raster settings, port, kiosk and job-source config.

Loaded from `profiles/lasersaur.json` (committed defaults) with an optional
`profile.local.json` next to it in `agent/` (git-ignored) layered on top for
per-PC settings such as the serial port. Defaults match driveboardapp config.py.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any

AGENT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_PROFILE = AGENT_DIR / "profiles" / "lasersaur.json"
LOCAL_OVERRIDE = AGENT_DIR / "profile.local.json"


@dataclass
class KioskConfig:
    host: str = "127.0.0.1"
    port: int = 8765
    # KeyboardEvent.code values that act as Start (USB arcade button = a keyboard key).
    start_keys: list[str] = field(default_factory=lambda: ["Space", "F13"])


@dataclass
class JobSourceConfig:
    type: str = "folder"  # "folder" (USB / shared drive) or "supabase" (web app queue)
    folder: str = "jobs"  # relative paths are relative to agent/
    poll_seconds: float = 3.0
    # supabase: put these in profile.local.json only (the password must never be committed)
    supabase_url: str = ""
    supabase_anon_key: str = ""
    machine_id: str = "lasersaur"
    machine_email: str = ""
    machine_password: str = ""


@dataclass
class MachineProfile:
    name: str = "Lasersaur"
    driver: str = "driveboard"
    serial_port: str = ""  # "" = auto-detect
    baudrate: int = 57600
    bed_width: float = 1220.0  # mm
    bed_height: float = 610.0  # mm
    seekrate: float = 6000.0  # mm/min, travel moves
    pxsize: float = 0.4  # mm, default raster line spacing / pass pxsize
    fill_leadin: float = 10.0  # mm, run-up for vector fills
    raster_leadin: float = 20.0  # mm, run-up for image rasters
    # Shifts right-to-left raster/fill rows in x (mm, + = right) to cancel
    # direction-dependent lag. Calibrate with a vertical-line test pattern.
    raster_bidir_offset_mm: float = 0.0
    kiosk: KioskConfig = field(default_factory=KioskConfig)
    job_source: JobSourceConfig = field(default_factory=JobSourceConfig)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "MachineProfile":
        known = {f.name for f in fields(cls)}
        unknown = set(d) - known - {"$comment"}
        if unknown:
            raise ValueError(f"unknown profile setting(s): {', '.join(sorted(unknown))}")
        kw = {k: v for k, v in d.items() if k in known}
        if "kiosk" in kw:
            kw["kiosk"] = KioskConfig(**kw["kiosk"])
        if "job_source" in kw:
            kw["job_source"] = JobSourceConfig(**kw["job_source"])
        prof = cls(**kw)
        prof.validate()
        return prof

    def validate(self) -> None:
        for name in ("bed_width", "bed_height", "seekrate", "pxsize", "baudrate"):
            if getattr(self, name) <= 0:
                raise ValueError(f"profile {name} must be > 0")
        for name in ("fill_leadin", "raster_leadin"):
            if getattr(self, name) < 0:
                raise ValueError(f"profile {name} must be >= 0")
        if abs(self.raster_bidir_offset_mm) > 5:
            raise ValueError("profile raster_bidir_offset_mm looks wrong (more than 5 mm)")

    def job_folder(self) -> Path:
        path = Path(self.job_source.folder)
        return path if path.is_absolute() else AGENT_DIR / path


def _merge(base: dict[str, Any], over: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_profile(path: Path | None = None, local: Path | None = LOCAL_OVERRIDE) -> MachineProfile:
    """Load the profile JSON, then apply the local override if it exists."""
    data: dict[str, Any] = {}
    src = path or DEFAULT_PROFILE
    if src.exists():
        data = json.loads(src.read_text(encoding="utf-8"))
    elif path is not None:
        raise FileNotFoundError(f"profile not found: {path}")
    if local is not None and local.exists():
        data = _merge(data, json.loads(local.read_text(encoding="utf-8")))
    return MachineProfile.from_dict(data)
