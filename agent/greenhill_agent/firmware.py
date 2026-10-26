"""Driveboard firmware files shipped in agent/firmware/ and the avrdude command that flashes them.

manifest.json lists each flashable version with its sha256; tools_win/ holds avrdude.
Everything is checksum-verified before use, so a corrupted copy on the laser PC is
refused instead of flashed. The command is the old driveboardapp one (backend/flash.py):
    avrdude -c arduino -b 115200 -P <port> -p atmega328p -C avrdude.conf -Uflash:w:<hex>:i
Running it goes through a `Runner`, so tests use a fake and never touch a port.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .profile import AGENT_DIR

FIRMWARE_DIR = AGENT_DIR / "firmware"

# runner(cmd, on_line) -> exit code; on_line gets each output line as it arrives
Runner = Callable[[list[str], Callable[[str], None]], int]


class FirmwareError(Exception):
    pass


@dataclass(frozen=True)
class FirmwareVersion:
    version: str  # "26.00"
    file: str
    label: str  # "limit back-off"
    description: str
    sha256: str

    @property
    def number(self) -> float:
        return float(self.version)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class FirmwareStore:
    """The firmware folder: manifest, hex files and avrdude."""

    def __init__(self, folder: Path = FIRMWARE_DIR) -> None:
        self.folder = Path(folder)
        try:
            m = json.loads((self.folder / "manifest.json").read_text(encoding="utf-8"))
            self.variant: str = m["variant"]
            self.mcu: str = m.get("mcu", "atmega328p")
            self.versions = [FirmwareVersion(v["version"], v["file"], v.get("label", ""),
                                             v.get("description", ""), v["sha256"].lower())
                             for v in m["versions"]]
            self.tools: dict[str, str] = {k: v.lower() for k, v in m.get("tools_win", {}).items()}
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise FirmwareError(f"firmware manifest missing or unreadable in {self.folder}: {e}") from e

    def get(self, version: str) -> FirmwareVersion:
        for v in self.versions:
            if v.version == version:
                return v
        raise FirmwareError(f"no firmware {version!r} (have {', '.join(v.version for v in self.versions)})")

    def _check(self, path: Path, expected: str, what: str) -> Path:
        if path.name != Path(path.name).name or not path.is_file():
            raise FirmwareError(f"{what} is missing: {path}")
        if sha256(path) != expected:
            raise FirmwareError(f"{what} is corrupted (checksum mismatch): {path.name}. "
                                "Copy the agent folder again before flashing.")
        return path

    def verified_hex(self, version: str) -> Path:
        v = self.get(version)
        if Path(v.file).name != v.file:  # manifest entries are bare file names
            raise FirmwareError(f"bad file name in manifest: {v.file!r}")
        return self._check(self.folder / v.file, v.sha256, f"firmware {v.version}")

    def verified_tools(self) -> tuple[Path, Path]:
        """(avrdude.exe, avrdude.conf), checksum-verified."""
        tools = self.folder / "tools_win"
        for name in ("avrdude.exe", "avrdude.conf"):
            if name not in self.tools:
                raise FirmwareError(f"{name} is not listed in the firmware manifest")
        for name, digest in self.tools.items():
            self._check(tools / name, digest, name)
        return tools / "avrdude.exe", tools / "avrdude.conf"

    def command(self, version: str, port: str) -> list[str]:
        """The avrdude command line, after verifying every file it uses."""
        if not port:
            raise FirmwareError("no serial port: set serial_port in profile.local.json")
        hexfile = self.verified_hex(version)
        avrdude, conf = self.verified_tools()
        return [str(avrdude), "-c", "arduino", "-b", "115200", "-P", port, "-p", self.mcu,
                "-C", str(conf), f"-Uflash:w:{hexfile}:i"]

    def describe(self) -> list[dict[str, object]]:
        out = []
        for v in self.versions:
            try:
                self.verified_hex(v.version)
                ok, err = True, None
            except FirmwareError as e:
                ok, err = False, str(e)
            out.append({"version": v.version, "label": v.label, "description": v.description,
                        "file": v.file, "ok": ok, "error": err})
        return out


def subprocess_runner(cmd: list[str], on_line: Callable[[str], None]) -> int:
    """Run avrdude, streaming output. avrdude draws its progress bar with \\r on stderr,
    so split on both \\r and \\n."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            creationflags=flags)
    assert proc.stdout is not None
    buf = b""
    while True:
        chunk = proc.stdout.read(64)
        if not chunk:
            break
        buf += chunk
        while True:
            cut = min((i for i in (buf.find(b"\n"), buf.find(b"\r")) if i >= 0), default=-1)
            if cut < 0:
                break
            line, buf = buf[:cut], buf[cut + 1:]
            if line.strip():
                on_line(line.decode(errors="replace").rstrip())
    if buf.strip():
        on_line(buf.decode(errors="replace").rstrip())
    return proc.wait()
