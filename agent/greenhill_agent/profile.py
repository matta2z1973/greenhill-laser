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
    # Off by default (teacher's choice): Start is the on-screen button only. Set e.g. ["F13"]
    # in profile.local.json for a USB arcade button that sends that key.
    start_keys: list[str] = field(default_factory=list)
    # The kiosk's own Edge profile (start-laser.bat: --user-data-dir), relative to agent/.
    # The Close button ends only Edge processes started with exactly this folder.
    browser_profile_dir: str = "kiosk-browser"


@dataclass
class JobSourceConfig:
    type: str = "folder"  # "folder" (USB / shared drive) or "supabase" (web app queue)
    folder: str = "jobs"  # relative paths are relative to agent/
    poll_seconds: float = 3.0
    # Also watch this folder (e.g. a shared drive, S:\LaserJobs or \\server\share\LaserJobs) for
    # downloaded *.greenhill-job.json files, shown in the same kiosk queue. "" = off. Only
    # with type "supabase"; relative paths are relative to agent/.
    watch_folder: str = ""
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
    # The same for vertical rasters (bottom-to-top lines, shifted in y): the Y axis can lag
    # differently from X.
    raster_bidir_offset_y_mm: float = 0.0
    # Firmware steps per mm (config.driveboard*.h). The firmware turns the raster pixel
    # width into steps with the X value even when a raster line runs along Y, so vertical
    # image rasters send pixel width * y/x to come out the right size.
    x_steps_per_mm: float = 88.88888888
    y_steps_per_mm: float = 90.90909090
    # The web app. The kiosk's "Edit this job" opens {web_url}/edit?job=...&from=kiosk in
    # the kiosk window, and the editor comes back to the kiosk with ?load=<new job id>.
    web_url: str = "https://greenhill-laser.vercel.app"
    # Teacher PIN for the kiosk's firmware update. Unset = firmware updates disabled. Only
    # ever in the git-ignored profile.local.json, never in a committed file.
    firmware_pin: str | None = None
    # "Initialize bed": per axis, travel at seekrate to this fraction of the bed size above,
    # then creep at this fraction of seekrate until the far switch trips (searching up to
    # bed_init_overrun_mm past the bed). The measured travel minus the margin is the bed.
    # The overrun is small on purpose: if a switch fails anyway, the head stops at most this
    # far past the nominal edge (it was 100 mm until a dead switch let the X axis reach the
    # frame). Each far switch is also checked by hand before the head moves toward it.
    bed_init_fast_fraction: float = 0.9
    # 5 % of seekrate (300 mm/min at 6000): slow enough that a switch the carriage misses
    # means a gentle bump at the frame, not a crash (was 10 %).
    bed_init_creep_fraction: float = 0.05
    bed_init_overrun_mm: float = 20.0
    bed_margin_mm: float = 2.0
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
        for name in ("bed_width", "bed_height", "seekrate", "pxsize", "baudrate",
                     "x_steps_per_mm", "y_steps_per_mm"):
            if getattr(self, name) <= 0:
                raise ValueError(f"profile {name} must be > 0")
        for name in ("fill_leadin", "raster_leadin"):
            if getattr(self, name) < 0:
                raise ValueError(f"profile {name} must be >= 0")
        if self.firmware_pin is not None and (not isinstance(self.firmware_pin, str)
                                              or len(self.firmware_pin) < 4):
            raise ValueError("profile firmware_pin must be a string of at least 4 characters")
        if not self.web_url.startswith(("https://", "http://")):
            raise ValueError("profile web_url must start with https://")
        if not 0 < self.bed_init_fast_fraction < 1:
            raise ValueError("profile bed_init_fast_fraction must be between 0 and 1")
        if not 0 < self.bed_init_creep_fraction <= 0.5:
            raise ValueError("profile bed_init_creep_fraction must be between 0 and 0.5")
        if self.bed_init_overrun_mm <= 0 or not 0 <= self.bed_margin_mm < 50:
            raise ValueError("profile bed_init_overrun_mm / bed_margin_mm look wrong")
        if self.job_source.watch_folder and self.job_source.type != "supabase":
            raise ValueError("profile job_source.watch_folder only works with job_source.type "
                             '"supabase" (a folder queue already is a folder)')
        for name in ("raster_bidir_offset_mm", "raster_bidir_offset_y_mm"):
            if abs(getattr(self, name)) > 5:
                raise ValueError(f"profile {name} looks wrong (more than 5 mm)")

    def job_folder(self) -> Path:
        path = Path(self.job_source.folder)
        return path if path.is_absolute() else AGENT_DIR / path

    def watch_folder(self) -> Path | None:
        if not self.job_source.watch_folder:
            return None
        path = Path(self.job_source.watch_folder)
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
