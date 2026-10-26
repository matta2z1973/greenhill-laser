"""Closing the kiosk window from the agent (the ✕ Close button).

A web page can't reliably close a kiosk-mode Edge window, so the agent does it. The
kiosk is started by scripts/windows/start-laser.bat with its own Edge profile
(--user-data-dir=<agent>\\kiosk-browser), which makes it a separate process tree from
anyone's normal Edge. Close finds the processes whose command line has *exactly* that
--user-data-dir and ends their tree with `taskkill /T`. Any other Edge window, even
with a different --user-data-dir, never matches. Closing never touches the agent itself.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

log = logging.getLogger(__name__)

_USER_DATA_DIR = re.compile(r'--user-data-dir=(?:"([^"]*)"|(\S+))', re.IGNORECASE)


@dataclass(frozen=True)
class Proc:
    pid: int
    ppid: int
    cmdline: str


Lister = Callable[[], list[Proc]]
Killer = Callable[[int], None]


def _norm(p: str) -> str:
    return os.path.normcase(os.path.normpath(p.strip().rstrip("\\/")))


def user_data_dir(cmdline: str) -> str | None:
    m = _USER_DATA_DIR.search(cmdline or "")
    return (m.group(1) if m.group(1) is not None else m.group(2)) if m else None


def kiosk_roots(procs: list[Proc], profile_dir: Path) -> list[Proc]:
    """The top processes of the kiosk browser: they use exactly profile_dir, and their parent
    doesn't (Edge's children carry the same flag; killing the root with /T ends them all)."""
    want = _norm(str(profile_dir))
    mine = {p.pid: p for p in procs if (d := user_data_dir(p.cmdline)) and _norm(d) == want}
    return [p for p in mine.values() if p.ppid not in mine]


def windows_processes() -> list[Proc]:
    """All processes with their command lines (CIM via PowerShell; no extra dependency)."""
    if sys.platform != "win32":
        return []
    cmd = ["powershell", "-NoProfile", "-Command",
           "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine"
           " | ConvertTo-Json -Compress"]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=30,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
    rows = json.loads(out or "[]")
    if isinstance(rows, dict):
        rows = [rows]
    return [Proc(int(r["ProcessId"]), int(r.get("ParentProcessId") or 0), r.get("CommandLine") or "")
            for r in rows]


def taskkill_tree(pid: int) -> None:
    subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True, timeout=30,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


class KioskBrowser:
    def __init__(self, profile_dir: Path, lister: Lister = windows_processes,
                 killer: Killer = taskkill_tree) -> None:
        self.profile_dir = Path(profile_dir)
        self._lister = lister
        self._killer = killer

    def find(self) -> list[Proc]:
        try:
            return kiosk_roots(self._lister(), self.profile_dir)
        except Exception as e:  # listing failed: close nothing rather than guess
            log.error("could not list processes: %s", e)
            return []

    def kill(self, roots: list[Proc]) -> None:
        for p in roots:
            log.info("closing kiosk browser (pid %s)", p.pid)
            self._killer(p.pid)
