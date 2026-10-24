"""Where queued jobs come from, and where their status goes.

`JobSource` is the seam between the agent and the queue. `LocalFolderJobSource`
works with a USB stick or shared drive; `SupabaseJobSource` is the web app's queue
(schema in supabase/migrations/).
"""

from __future__ import annotations

import json
import logging
import shutil
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class QueuedJob:
    id: str
    name: str
    submitted_at: datetime | None = None
    submitted_by: str | None = None


class JobSourceError(Exception):
    pass


@dataclass(frozen=True)
class RemoteFlags:
    """What remote users asked for. Remote users may cancel or stop, never start."""
    canceled: bool = False
    stop_requested: bool = False


class JobSource(ABC):
    """A queue of greenhill-job documents for this machine.

    Lifecycle of one job: list_queued() -> claim() -> report_progress()* ->
    mark_done() or mark_failed(). A claimed job no longer appears in list_queued().
    """

    @abstractmethod
    def list_queued(self) -> list[QueuedJob]:
        """Jobs waiting to run, oldest first."""

    @abstractmethod
    def claim(self, job_id: str) -> dict[str, Any]:
        """Take a job for this machine and return its greenhill-job dict.

        Raises JobSourceError if it is gone, already claimed, or unreadable.
        """

    @abstractmethod
    def release(self, job_id: str) -> None:
        """Give a claimed (but not started) job back to the queue."""

    @abstractmethod
    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        """Live status: state is "loaded", "running" or "paused"; progress 0..1."""

    @abstractmethod
    def mark_done(self, job_id: str) -> None: ...

    @abstractmethod
    def mark_failed(self, job_id: str, reason: str) -> None: ...

    def remote_flags(self, job_id: str) -> RemoteFlags:
        """Cancel/stop requests made from the web for a claimed job."""
        return RemoteFlags()

    def heartbeat(self, snapshot: dict[str, Any]) -> None:
        """Publish machine status so the web app can show it. Optional."""


class LocalFolderJobSource(JobSource):
    """Reads `*.json` greenhill-jobs from a folder (USB stick, shared drive).

    Finished files move to `done/`, failed ones to `failed/` with a `.error.txt`
    alongside, so the folder itself always shows what is still queued. Claims are
    held in memory: if the agent restarts, claimed jobs simply reappear.
    """

    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        self._claimed: set[str] = set()
        self.progress: dict[str, tuple[str, float, str]] = {}  # last report, for the kiosk

    def _path(self, job_id: str) -> Path:
        # ids are bare file names; refuse anything that could escape the folder
        if Path(job_id).name != job_id or not job_id.endswith(".json"):
            raise JobSourceError(f"invalid job id {job_id!r}")
        return self.folder / job_id

    def list_queued(self) -> list[QueuedJob]:
        if not self.folder.is_dir():
            return []
        out = []
        for f in sorted(self.folder.glob("*.json"), key=lambda p: (p.stat().st_mtime, p.name)):
            if f.name in self._claimed:
                continue
            name = f.stem
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("name"), str):
                    name = data["name"]
            except (OSError, ValueError):
                pass  # still listed; claim() reports the problem
            mtime = datetime.fromtimestamp(f.stat().st_mtime, tz=timezone.utc)
            out.append(QueuedJob(id=f.name, name=name, submitted_at=mtime))
        return out

    def claim(self, job_id: str) -> dict[str, Any]:
        path = self._path(job_id)
        if job_id in self._claimed:
            raise JobSourceError(f"{job_id} is already claimed")
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError as e:
            raise JobSourceError(f"{job_id} is no longer in {self.folder}") from e
        except (OSError, ValueError) as e:
            raise JobSourceError(f"{job_id} is not readable JSON: {e}") from e
        self._claimed.add(job_id)
        return data

    def release(self, job_id: str) -> None:
        self._claimed.discard(job_id)
        self.progress.pop(job_id, None)

    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        self.progress[job_id] = (state, progress, message)

    def _move(self, job_id: str, sub: str) -> Path | None:
        src = self._path(job_id)
        dest_dir = self.folder / sub
        dest_dir.mkdir(exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        dest = dest_dir / f"{src.stem}.{stamp}{src.suffix}"
        try:
            shutil.move(str(src), dest)
        except OSError as e:
            log.error("could not move %s to %s: %s", src, dest, e)
            return None
        finally:
            self._claimed.discard(job_id)
            self.progress.pop(job_id, None)
        return dest

    def mark_done(self, job_id: str) -> None:
        self._move(job_id, "done")

    def mark_failed(self, job_id: str, reason: str) -> None:
        dest = self._move(job_id, "failed")
        if dest is not None:
            dest.with_suffix(".error.txt").write_text(reason + "\n", encoding="utf-8")


class SupabaseJobSource(JobSource):
    """The web app's queue: `public.jobs` rows plus job files in the `jobs` bucket.

    Signs in as the machine account (role 'machine' in public.profiles) and only
    connects outbound. Claims are atomic: the update only matches while the row is
    still 'queued', so a job can't be taken twice or after its owner canceled it.
    """

    def __init__(self, url: str, anon_key: str, email: str, password: str,
                 machine_id: str = "lasersaur", *,
                 transport: httpx.BaseTransport | None = None,
                 clock: Any = time.time) -> None:
        if not (url and anon_key and email and password):
            raise JobSourceError(
                "Supabase job source needs supabase_url, supabase_anon_key, machine_email "
                "and machine_password in profile.local.json")
        self.machine_id = machine_id
        self._email, self._password = email, password
        self._clock = clock
        self._http = httpx.Client(base_url=url.rstrip("/"), transport=transport, timeout=15.0,
                                  headers={"apikey": anon_key})
        self._token = ""
        self._refresh = ""
        self._expires_at = 0.0
        self._started: set[str] = set()

    # ------------------------------------------------------------------ auth + http

    def _sign_in(self) -> None:
        if self._refresh:
            r = self._http.post("/auth/v1/token", params={"grant_type": "refresh_token"},
                                json={"refresh_token": self._refresh})
            if r.status_code == 200:
                return self._store_session(r.json())
        r = self._http.post("/auth/v1/token", params={"grant_type": "password"},
                            json={"email": self._email, "password": self._password})
        if r.status_code != 200:
            raise JobSourceError(f"machine sign-in failed ({r.status_code}): {r.text[:200]}")
        self._store_session(r.json())

    def _store_session(self, s: dict[str, Any]) -> None:
        self._token = s["access_token"]
        self._refresh = s.get("refresh_token", "")
        # renew a minute early so a request never goes out with an expiring token
        self._expires_at = self._clock() + float(s.get("expires_in", 3600)) - 60

    def _request(self, method: str, path: str, *, headers: dict[str, str] | None = None,
                 **kw: Any) -> httpx.Response:
        if not self._token or self._clock() >= self._expires_at:
            self._sign_in()
        for attempt in range(2):
            try:
                r = self._http.request(method, path, **kw, headers={
                    "Authorization": f"Bearer {self._token}", **(headers or {})})
            except httpx.HTTPError as e:
                raise JobSourceError(f"cannot reach the job queue: {e}") from e
            if r.status_code == 401 and attempt == 0:
                self._sign_in()  # token revoked or clock skew; retry once
                continue
            if r.status_code >= 400:
                raise JobSourceError(f"job queue error {r.status_code}: {r.text[:200]}")
            return r
        raise JobSourceError("job queue rejected the machine's sign-in")

    def _update_job(self, job_id: str, values: dict[str, Any], *,
                    only_status: tuple[str, ...] = ()) -> list[dict[str, Any]]:
        params = {"id": f"eq.{job_id}"}
        if only_status:
            params["status"] = f"in.({','.join(only_status)})"
        r = self._request("PATCH", "/rest/v1/jobs", params=params, json=values,
                          headers={"Prefer": "return=representation"})
        return r.json()

    @staticmethod
    def _now() -> str:
        return datetime.now(timezone.utc).isoformat()

    # ------------------------------------------------------------------ JobSource

    def list_queued(self) -> list[QueuedJob]:
        r = self._request("GET", "/rest/v1/jobs", params={
            "select": "id,name,queued_at,owner:profiles(email,full_name)",
            "machine_id": f"eq.{self.machine_id}", "status": "eq.queued",
            "order": "queued_at.asc"})
        out = []
        for row in r.json():
            owner = row.get("owner") or {}
            out.append(QueuedJob(
                id=row["id"], name=row["name"],
                submitted_at=datetime.fromisoformat(row["queued_at"]) if row.get("queued_at") else None,
                submitted_by=owner.get("full_name") or owner.get("email")))
        return out

    def claim(self, job_id: str) -> dict[str, Any]:
        rows = self._update_job(job_id, {"status": "loaded", "progress": 0, "error": None},
                                only_status=("queued",))
        if not rows:
            raise JobSourceError("This job was canceled or is already loaded")
        path = rows[0]["job_path"]
        try:
            r = self._request("GET", f"/storage/v1/object/jobs/{quote(path)}")
            return r.json()
        except (JobSourceError, ValueError) as e:
            self.release(job_id)
            raise JobSourceError(f"could not download the job file: {e}") from e

    def release(self, job_id: str) -> None:
        self._started.discard(job_id)
        self._update_job(job_id, {"status": "queued", "progress": 0}, only_status=("loaded",))

    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        values: dict[str, Any] = {
            "status": state, "progress": round(max(0.0, min(progress, 1.0)) * 100, 2)}
        if state == "running" and job_id not in self._started:
            self._started.add(job_id)
            values["started_at"] = self._now()
        # never resurrect a job its owner canceled
        self._update_job(job_id, values, only_status=("loaded", "running", "paused"))

    def mark_done(self, job_id: str) -> None:
        self._started.discard(job_id)
        self._update_job(job_id, {"status": "done", "progress": 100, "finished_at": self._now()})

    def mark_failed(self, job_id: str, reason: str) -> None:
        self._started.discard(job_id)
        self._update_job(job_id, {"status": "failed", "error": reason, "finished_at": self._now()})

    def remote_flags(self, job_id: str) -> RemoteFlags:
        r = self._request("GET", "/rest/v1/jobs", params={
            "select": "status,stop_requested", "id": f"eq.{job_id}"})
        rows = r.json()
        if not rows:
            return RemoteFlags(canceled=True)  # deleted by a teacher
        return RemoteFlags(canceled=rows[0]["status"] == "canceled",
                           stop_requested=bool(rows[0]["stop_requested"]))

    def heartbeat(self, snapshot: dict[str, Any]) -> None:
        m = snapshot.get("machine", {})
        job = snapshot.get("job")
        state = snapshot.get("run_state", "idle")
        if not m.get("connected"):
            state = "offline"
        elif state == "idle" and any(k != "requested" for k in m.get("stops", [])):
            state = "error"  # limit switch or firmware error: someone must home it at the laser
        status = {
            "state": state,
            "ready": m.get("ready"), "door_open": m.get("door_open"),
            "chiller_off": m.get("chiller_off"), "stop_messages": m.get("stop_messages", []),
            "message": snapshot.get("message", ""),
            "message_is_error": snapshot.get("message_is_error", False),
            "loaded_job_name": job.get("name") if job else None,
        }
        self._request("PATCH", "/rest/v1/machines", params={"id": f"eq.{self.machine_id}"},
                      json={"status": status, "last_seen": self._now(),
                            "current_job_id": job["id"] if job else None})
