"""Where queued jobs come from, and where their status goes.

`JobSource` is the seam between the agent and the queue. `LocalFolderJobSource`
works with a USB stick or shared drive; `SupabaseJobSource` is the web app's queue
(schema in supabase/migrations/). `CombinedJobSource` adds a watched shared-drive folder
(`WatchedFolderJobSource`) to the web queue.
"""

from __future__ import annotations

import heapq
import json
import logging
import os
import re
import shutil
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, TypeVar
from urllib.parse import quote

import httpx

from .preview import thumbnail_svg

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class QueuedJob:
    id: str
    name: str
    submitted_at: datetime | None = None
    submitted_by: str | None = None
    est_seconds: int | None = None
    material: str | None = None
    note: str | None = None  # e.g. why its last run was stopped
    position: datetime | None = None  # sort key for the queue; defaults to submitted_at
    # the laser requires a teacher's approval and this job hasn't got it: don't load or start
    needs_approval: bool = False


@dataclass(frozen=True)
class ArchivedJob:
    """A finished job: status is "done", "failed" or "canceled"."""
    id: str
    name: str
    status: str
    finished_at: datetime | None = None
    submitted_by: str | None = None
    error: str | None = None
    material: str | None = None


ARCHIVE_LIMIT = 300


class JobSourceError(Exception):
    pass


@dataclass(frozen=True)
class RemoteFlags:
    """What remote users asked for. Remote users may cancel or stop, never start."""
    canceled: bool = False
    stop_requested: bool = False
    note: str | None = None  # e.g. "Replaced by an edited copy" on a canceled job
    needs_approval: bool = False  # approval required and missing (or taken back)


class JobSource(ABC):
    """A queue of greenhill-job documents for this machine.

    Lifecycle of one job: list_queued() -> claim() -> report_progress()* ->
    mark_done() or mark_failed(). A claimed job no longer appears in list_queued().
    """

    # Jobs can be opened in the web editor ("Edit this job" at the kiosk). Only the web
    # app's queue has an editor; folder jobs are plain files.
    supports_editing = False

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

    def approve(self, job_id: str) -> None:
        """A teacher approved a waiting job (at the kiosk, after the PIN). Approval only allows
        the job to be started here; it never starts anything."""
        raise JobSourceError("Jobs from this queue don't need approval")

    def heartbeat(self, snapshot: dict[str, Any]) -> None:
        """Publish machine status so the web app can show it. Optional."""

    def publish_bed_size(self, width_mm: float, height_mm: float, calibrated_at: datetime) -> None:
        """Tell the web app the measured (effective) bed, so the editor uses it. Optional."""

    def requeue_stopped(self, job_id: str, note: str) -> None:
        """A running job was stopped: put it back in the queue (keeping its place) with a note."""
        self.release(job_id)

    def requeue(self, job_id: str) -> str:
        """Move an archived job back to the end of the queue; returns its queued id."""
        raise JobSourceError("This job source can't re-queue jobs")

    def set_queue_position(self, job_id: str, position: datetime) -> None:
        """Move a queued job: the queue runs in ascending position order."""
        raise JobSourceError("This job source can't reorder the queue")

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        """Finished jobs, newest first, optionally within [since, until)."""
        return []

    def delete(self, job_id: str) -> None:
        """Remove a waiting or finished job (never a running one) and its files."""
        raise JobSourceError("This job source can't delete jobs")

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        """(image bytes, media type) for a queued or archived job, if one can be made."""
        return None

    def recover_abandoned(self) -> list[str]:
        """At agent start: jobs this machine left claimed (the agent closed or crashed with
        one loaded or running) go back to the queue in their old place. Returns their ids."""
        return []

    def editor_session(self) -> dict[str, Any]:
        """A web session for the kiosk's Edit tab (access_token, refresh_token, expires_in)."""
        raise JobSourceError("This job source has no web editor")

    def can_edit(self, job_id: str) -> bool:
        """Whether this job can be opened in the web editor (per job: a combined source has
        web jobs that can and shared-drive files that can't)."""
        return self.supports_editing

    def status_note(self) -> str | None:
        """A short problem to show at the kiosk (e.g. an unreachable shared drive), or None."""
        return None


def _in_range(t: datetime | None, since: datetime | None, until: datetime | None) -> bool:
    if t is None:
        return since is None and until is None
    return (since is None or t >= since) and (until is None or t < until)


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
        self.notes: dict[str, str] = {}  # job id -> note shown in the queue (in memory only)

    ARCHIVE_DIRS = {"done": "done", "failed": "failed"}

    def _path(self, job_id: str) -> Path:
        # ids are bare file names; refuse anything that could escape the folder
        if Path(job_id).name != job_id or not job_id.endswith(".json"):
            raise JobSourceError(f"invalid job id {job_id!r}")
        return self.folder / job_id

    def _any_path(self, job_id: str) -> Path:
        """Queued ids are file names; archived ones are "done/<file>" or "failed/<file>"."""
        sub, sep, name = job_id.partition("/")
        if not sep:
            return self._path(job_id)
        if sub not in self.ARCHIVE_DIRS or Path(name).name != name or not name.endswith(".json"):
            raise JobSourceError(f"invalid job id {job_id!r}")
        return self.folder / sub / name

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
            out.append(QueuedJob(id=f.name, name=name, submitted_at=mtime, note=self.notes.get(f.name),
                                 position=mtime))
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
        self.notes.pop(job_id, None)

    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        self.progress[job_id] = (state, progress, message)

    def _move(self, job_id: str, sub: str) -> Path | None:
        src = self._path(job_id)
        dest_dir = self.folder / sub
        stamp = time.strftime("%Y%m%d-%H%M%S")
        dest = dest_dir / f"{src.stem}.{stamp}{src.suffix}"
        try:
            dest_dir.mkdir(exist_ok=True)  # inside the try: a read-only drive must not raise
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
            try:
                dest.with_suffix(".error.txt").write_text(reason + "\n", encoding="utf-8")
            except OSError as e:
                log.error("could not write the error note for %s: %s", dest, e)

    @staticmethod
    def _name_of(f: Path) -> str:
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("name"), str):
                return data["name"]
        except (OSError, ValueError):
            pass
        return f.stem

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        out = []
        for sub, status in (("done", "done"), ("failed", "failed")):
            d = self.folder / sub
            if not d.is_dir():
                continue
            for f in d.glob("*.json"):
                t = datetime.fromtimestamp(f.stat().st_mtime, tz=timezone.utc)
                if not _in_range(t, since, until):
                    continue
                err = f.with_suffix(".error.txt")
                out.append(ArchivedJob(
                    id=f"{sub}/{f.name}", name=self._name_of(f), status=status, finished_at=t,
                    error=err.read_text(encoding="utf-8").strip() if err.exists() else None))
        out.sort(key=lambda j: j.finished_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
        return out[:ARCHIVE_LIMIT]

    def delete(self, job_id: str) -> None:
        path = self._any_path(job_id)
        if job_id in self._claimed:
            raise JobSourceError("Unload the job before deleting it")
        try:
            path.unlink()
        except FileNotFoundError as e:
            raise JobSourceError("That job is already gone") from e
        path.with_suffix(".error.txt").unlink(missing_ok=True)

    def requeue_stopped(self, job_id: str, note: str) -> None:
        self.release(job_id)  # the file never left the folder, so it keeps its place
        self.notes[job_id] = note

    def requeue(self, job_id: str) -> str:
        if "/" not in job_id:
            raise JobSourceError("That job is already in the queue")
        src = self._any_path(job_id)
        if not src.exists():
            raise JobSourceError("That job is already gone")
        stem = re.sub(r"\.\d{8}-\d{6}$", "", src.stem)  # drop the archive timestamp
        dest = self.folder / f"{stem}.json"
        n = 2
        while dest.exists():
            dest = self.folder / f"{stem}-{n}.json"
            n += 1
        shutil.move(str(src), dest)
        src.with_suffix(".error.txt").unlink(missing_ok=True)
        os.utime(dest)  # the queue is ordered by file time: this puts it at the end
        return dest.name

    def set_queue_position(self, job_id: str, position: datetime) -> None:
        path = self._path(job_id)
        if not path.exists():
            raise JobSourceError("That job is no longer in the queue")
        t = position.timestamp()
        os.utime(path, (t, t))  # the folder queue is ordered by file time

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        try:
            data = json.loads(self._any_path(job_id).read_text(encoding="utf-8"))
        except (OSError, ValueError, JobSourceError):
            return None
        return (thumbnail_svg(data).encode(), "image/svg+xml") if isinstance(data, dict) else None


T = TypeVar("T")

UNREACHABLE_NOTE = "Shared drive folder not reachable"
READ_ONLY_NOTE = "Shared drive folder is read-only: finished jobs stay in it"


def _is_job_doc(data: Any) -> bool:
    return isinstance(data, dict) and data.get("format") == "greenhill-job"


class WatchedFolderJobSource(LocalFolderJobSource):
    """A shared-drive folder watched alongside the web queue (`job_source.watch_folder`).

    Like LocalFolderJobSource (same ids, done/ and failed/ subfolders, reordering by file
    time), but built for a network path that may be slow, read-only or gone:
    - the folder is listed on a background thread and list_queued() returns the latest
      listing, so a hung drive can't stall the agent's loop (which also watches the cut);
    - every other file operation gives up after `op_timeout` seconds;
    - only files that parse as greenhill-job documents are listed, and only once they have
      been unchanged for `settle_seconds`, so a copy still being written is never loaded;
    - finished jobs are hidden at once and moved to done/ or failed/ in the background. If
      the move fails (read-only drive) they stay hidden until the agent restarts, so a job
      that already ran can't silently come back to the queue.
    """

    def __init__(self, folder: Path, *, scan_seconds: float = 1.0, settle_seconds: float = 2.0,
                 op_timeout: float = 5.0, list_wait: float = 0.5, background: bool = True,
                 clock: Callable[[], float] = time.time) -> None:
        super().__init__(folder)
        self.scan_seconds = scan_seconds
        self.settle_seconds = settle_seconds
        self.op_timeout = op_timeout
        self.list_wait = list_wait
        self.background = background
        self._clock = clock  # wall clock, compared with file times
        self._lock = threading.Lock()
        self._cache: list[tuple[int, QueuedJob]] = []  # (mtime_ns, job), queue order
        # file name -> ((mtime_ns, size), job name or None = not a job): files are only
        # re-read when they change, which also logs each bad file once, not every poll
        self._docs: dict[str, tuple[tuple[int, int], str | None]] = {}
        self._finished: dict[str, int] = {}  # file name -> mtime_ns of a file that already ran
        self._claimed_mtime: dict[str, int] = {}
        self._trusted: dict[str, int] = {}  # file times we set ourselves: no settle wait
        self._scan_thread: threading.Thread | None = None
        self._scan_started = float("-inf")
        self._last_scan = float("-inf")
        self._error: str | None = None
        self._write_failed = False

    # ------------------------------------------------------------------ health

    def status_note(self) -> str | None:
        if self._error:
            return self._error
        return READ_ONLY_NOTE if self._write_failed else None

    def _set_error(self, why: object) -> None:
        if self._error is None:
            log.warning("shared drive folder %s not reachable: %s", self.folder, why)
        self._error = UNREACHABLE_NOTE

    def _clear_error(self) -> None:
        if self._error is not None:
            log.info("shared drive folder %s is reachable again", self.folder)
        self._error = None

    def _bounded(self, what: str, fn: Callable[[], T]) -> T:
        """Run a file operation, giving up after op_timeout (a dead network path can block
        for a minute or more). A late result is dropped."""
        box: dict[str, Any] = {}

        def run() -> None:
            try:
                box["value"] = fn()
            except BaseException as e:  # re-raised in the caller's thread
                box["error"] = e

        t = threading.Thread(target=run, name=f"watch-folder-{what}", daemon=True)
        t.start()
        t.join(self.op_timeout)
        if t.is_alive():
            self._set_error(f"{what} took longer than {self.op_timeout:g} s")
            raise JobSourceError("The shared drive folder is not responding; try again later")
        if "error" in box:
            raise box["error"]
        return box["value"]  # type: ignore[no-any-return]

    # ------------------------------------------------------------------ listing

    def _kick_scan(self) -> None:
        now = time.monotonic()
        with self._lock:
            t = self._scan_thread
            if t is not None and t.is_alive():
                if now - self._scan_started > self.op_timeout:
                    self._set_error(f"listing took longer than {self.op_timeout:g} s")
                return
            if now - self._last_scan < self.scan_seconds:
                return
            self._last_scan = self._scan_started = now
            t = self._scan_thread = threading.Thread(target=self._scan, name="watch-folder-scan",
                                                     daemon=True)
            t.start()
        t.join(self.list_wait)  # a healthy drive answers well within this: fresh results

    def _read_title(self, name: str) -> str | None:
        """The job's display name, or None if the file isn't a greenhill-job. OSError
        propagates (try again next scan)."""
        try:
            data = json.loads((self.folder / name).read_text(encoding="utf-8"))
        except ValueError as e:
            log.warning("ignoring %s in the shared drive folder: not valid JSON (%s)", name, e)
            return None
        if not _is_job_doc(data):
            log.warning("ignoring %s in the shared drive folder: not a greenhill-job file", name)
            return None
        title = data.get("name")
        return title if isinstance(title, str) and title else Path(name).stem

    def _scan(self) -> None:
        try:
            if not self.folder.is_dir():
                raise OSError("not found (drive not connected?)")
            entries = []
            for f in self.folder.glob("*.json"):
                st = f.stat()
                entries.append((f.name, st.st_mtime_ns, st.st_size))
        except OSError as e:
            self._set_error(e)
            return
        self._clear_error()
        now = self._clock()
        found: list[tuple[int, QueuedJob]] = []
        for name, mtime_ns, size in entries:
            if now - mtime_ns / 1e9 < self.settle_seconds and self._trusted.get(name) != mtime_ns:
                continue  # may still be being copied in; look again next time
            key = (mtime_ns, size)
            cached = self._docs.get(name)
            if cached is not None and cached[0] == key:
                title = cached[1]
            else:
                try:
                    title = self._read_title(name)
                except OSError as e:
                    log.info("could not read %s in the shared drive folder: %s", name, e)
                    continue
                self._docs[name] = (key, title)
            if title is None:
                continue
            t = datetime.fromtimestamp(mtime_ns / 1e9, tz=timezone.utc)
            found.append((mtime_ns, QueuedJob(id=name, name=title, submitted_at=t, position=t)))
        found.sort(key=lambda e: (e[0], e[1].id))
        present = {e[0] for e in entries}
        with self._lock:
            self._cache = found
            for name in [n for n in self._docs if n not in present]:
                del self._docs[name]

    def list_queued(self) -> list[QueuedJob]:
        if self.background:
            self._kick_scan()
        else:
            self._scan()
        with self._lock:
            cache = list(self._cache)
        return [replace(q, note=self.notes.get(q.id)) for mtime_ns, q in cache
                if q.id not in self._claimed and self._finished.get(q.id) != mtime_ns]

    # ------------------------------------------------------------------ one job

    def claim(self, job_id: str) -> dict[str, Any]:
        path = self._path(job_id)
        if job_id in self._claimed:
            raise JobSourceError(f"{job_id} is already claimed")

        def read() -> tuple[int, Any]:
            mtime_ns = path.stat().st_mtime_ns
            return mtime_ns, json.loads(path.read_text(encoding="utf-8"))

        try:
            mtime_ns, data = self._bounded("claim", read)
        except FileNotFoundError as e:
            raise JobSourceError("That file is no longer in the shared drive folder") from e
        except (OSError, ValueError) as e:
            raise JobSourceError(f"{job_id} is not readable JSON: {e}") from e
        if not _is_job_doc(data):
            raise JobSourceError(f"{job_id} is not a greenhill-job file")
        if self._finished.get(job_id) == mtime_ns:
            raise JobSourceError("This job has already run")
        self._claimed.add(job_id)
        self._claimed_mtime[job_id] = mtime_ns
        return data  # type: ignore[no-any-return]

    def release(self, job_id: str) -> None:
        super().release(job_id)
        self._claimed_mtime.pop(job_id, None)

    def requeue_stopped(self, job_id: str, note: str) -> None:
        super().requeue_stopped(job_id, note)
        self._claimed_mtime.pop(job_id, None)

    def _finish(self, job_id: str, move: Callable[[], None]) -> None:
        """Hide the finished file now and move it in the background: the agent calls this
        while holding its lock, and a network move can take long or fail."""
        self._path(job_id)  # validate the id before anything changes
        mtime_ns = self._claimed_mtime.pop(job_id, None)
        if mtime_ns is not None:
            self._finished[job_id] = mtime_ns
        self._claimed.discard(job_id)
        self.progress.pop(job_id, None)
        self.notes.pop(job_id, None)
        threading.Thread(target=move, name="watch-folder-move", daemon=True).start()

    def _move(self, job_id: str, sub: str) -> Path | None:
        dest = super()._move(job_id, sub)
        if dest is None:
            if not self._write_failed:
                log.warning("finished job %s stays in the shared drive folder (hidden until the "
                            "agent restarts)", job_id)
            self._write_failed = True
        else:
            self._write_failed = False
            self._finished.pop(job_id, None)  # gone: a new file with this name is a new job
        return dest

    def mark_done(self, job_id: str) -> None:
        self._finish(job_id, lambda: LocalFolderJobSource.mark_done(self, job_id))

    def mark_failed(self, job_id: str, reason: str) -> None:
        self._finish(job_id, lambda: LocalFolderJobSource.mark_failed(self, job_id, reason))

    def set_queue_position(self, job_id: str, position: datetime) -> None:
        path = self._path(job_id)

        def move() -> int:
            LocalFolderJobSource.set_queue_position(self, job_id, position)
            return path.stat().st_mtime_ns

        try:
            self._trusted[job_id] = self._bounded("reorder", move)
        except OSError as e:
            raise JobSourceError(f"Couldn't move it in the shared drive folder: {e}") from e

    def requeue(self, job_id: str) -> str:
        def run() -> tuple[str, int]:
            name = LocalFolderJobSource.requeue(self, job_id)
            return name, (self.folder / name).stat().st_mtime_ns

        try:
            name, mtime_ns = self._bounded("requeue", run)
        except OSError as e:
            raise JobSourceError(f"Couldn't move it in the shared drive folder: {e}") from e
        self._trusted[name] = mtime_ns  # just touched by us, not half-copied
        return name

    def delete(self, job_id: str) -> None:
        try:
            self._bounded("delete", lambda: LocalFolderJobSource.delete(self, job_id))
        except OSError as e:
            raise JobSourceError(f"Couldn't delete it from the shared drive folder: {e}") from e

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        if self._error:
            return []
        try:
            return self._bounded("archive",
                                 lambda: LocalFolderJobSource.list_archive(self, since, until))
        except (OSError, JobSourceError) as e:
            log.warning("could not list finished jobs in the shared drive folder: %s", e)
            return []

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        if self._error:
            return None
        try:
            return self._bounded("thumbnail", lambda: LocalFolderJobSource.thumbnail(self, job_id))
        except (OSError, JobSourceError):
            return None


def _queue_key(q: QueuedJob) -> datetime:
    return q.position or q.submitted_at or datetime.max.replace(tzinfo=timezone.utc)


class CombinedJobSource(JobSource):
    """The web queue plus a watched shared-drive folder, shown as one queue.

    Folder jobs get ids prefixed with `drive:` (web ids are UUIDs, so they can't clash), and
    each call goes to the source the id belongs to. Machine-wide calls (heartbeat, bed size,
    recovery, editor sign-in) go to the primary. Folder jobs, like all jobs, only run after
    Start at the kiosk, through the same validation and fit check.
    """

    PREFIX = "drive:"

    def __init__(self, primary: JobSource, watched: JobSource) -> None:
        self.primary = primary
        self.watched = watched
        self.supports_editing = primary.supports_editing

    def _route(self, job_id: str) -> tuple[JobSource, str]:
        if job_id.startswith(self.PREFIX):
            return self.watched, job_id[len(self.PREFIX):]
        return self.primary, job_id

    def list_queued(self) -> list[QueuedJob]:
        web = self.primary.list_queued()
        try:
            drive = [replace(q, id=self.PREFIX + q.id) for q in self.watched.list_queued()]
        except Exception as e:  # the web queue must keep working whatever the folder does
            log.warning("listing the shared drive folder failed: %s", e)
            drive = []
        # each list is already in queue order: merge by position (file time for folder jobs)
        return list(heapq.merge(web, drive, key=_queue_key))

    def claim(self, job_id: str) -> dict[str, Any]:
        src, inner = self._route(job_id)
        return src.claim(inner)

    def release(self, job_id: str) -> None:
        src, inner = self._route(job_id)
        src.release(inner)

    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        src, inner = self._route(job_id)
        src.report_progress(inner, state, progress, message)

    def mark_done(self, job_id: str) -> None:
        src, inner = self._route(job_id)
        src.mark_done(inner)

    def mark_failed(self, job_id: str, reason: str) -> None:
        src, inner = self._route(job_id)
        src.mark_failed(inner, reason)

    def remote_flags(self, job_id: str) -> RemoteFlags:
        src, inner = self._route(job_id)
        return src.remote_flags(inner)

    def approve(self, job_id: str) -> None:
        src, inner = self._route(job_id)
        src.approve(inner)

    def requeue_stopped(self, job_id: str, note: str) -> None:
        src, inner = self._route(job_id)
        src.requeue_stopped(inner, note)

    def requeue(self, job_id: str) -> str:
        src, inner = self._route(job_id)
        new_id = src.requeue(inner)
        return self.PREFIX + new_id if src is self.watched else new_id

    def set_queue_position(self, job_id: str, position: datetime) -> None:
        src, inner = self._route(job_id)
        src.set_queue_position(inner, position)

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        web = self.primary.list_archive(since, until)
        try:
            drive = [replace(a, id=self.PREFIX + a.id)
                     for a in self.watched.list_archive(since, until)]
        except Exception as e:
            log.warning("listing the shared drive folder's finished jobs failed: %s", e)
            drive = []
        out = web + drive
        out.sort(key=lambda j: j.finished_at or datetime.min.replace(tzinfo=timezone.utc),
                 reverse=True)
        return out[:ARCHIVE_LIMIT]

    def delete(self, job_id: str) -> None:
        src, inner = self._route(job_id)
        src.delete(inner)

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        src, inner = self._route(job_id)
        return src.thumbnail(inner)

    def can_edit(self, job_id: str) -> bool:
        src, inner = self._route(job_id)
        return src is self.primary and self.primary.can_edit(inner)

    def status_note(self) -> str | None:
        return self.watched.status_note() or self.primary.status_note()

    def heartbeat(self, snapshot: dict[str, Any]) -> None:
        self.primary.heartbeat(snapshot)

    def publish_bed_size(self, width_mm: float, height_mm: float, calibrated_at: datetime) -> None:
        self.primary.publish_bed_size(width_mm, height_mm, calibrated_at)

    def recover_abandoned(self) -> list[str]:
        return self.primary.recover_abandoned()  # folder claims are in memory only

    def editor_session(self) -> dict[str, Any]:
        return self.primary.editor_session()


class SupabaseJobSource(JobSource):
    """The web app's queue: `public.jobs` rows plus job files in the `jobs` bucket.

    Signs in as the machine account (role 'machine' in public.profiles) and only
    connects outbound. Claims are atomic: the update only matches while the row is
    still 'queued', so a job can't be taken twice or after its owner canceled it.
    """

    supports_editing = True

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
        self._thumbs: dict[str, tuple[bytes, str]] = {}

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

    def recover_abandoned(self) -> list[str]:
        """Loaded jobs go back to "queued" as they were; running or paused ones too, with a
        note, because part of them may already be cut. queued_at is untouched, so each keeps
        its place in line."""
        ids = []
        for status, values in (
                ("loaded", {"status": "queued", "progress": 0}),
                ("running,paused", {"status": "queued", "progress": 0, "stop_requested": False,
                                    "started_at": None, "error": 'The laser PC restarted during this job; check the material before running it again.'})):
            r = self._request("PATCH", "/rest/v1/jobs",
                              params={"machine_id": f"eq.{self.machine_id}",
                                      "status": f"in.({status})"},
                              json=values, headers={"Prefer": "return=representation"})
            ids += [row["id"] for row in r.json()]
        return ids

    def editor_session(self) -> dict[str, Any]:
        """A separate sign-in of the machine account for the kiosk's Edit tab. Never the
        agent's own session: the editor refreshes its tokens on its own, and Supabase
        refresh tokens are single-use, so sharing one would sign the agent out."""
        try:
            r = self._http.post("/auth/v1/token", params={"grant_type": "password"},
                                json={"email": self._email, "password": self._password})
        except httpx.HTTPError as e:
            raise JobSourceError("The laser PC couldn't reach the website; check the internet "
                                 "connection") from e
        if r.status_code != 200:
            raise JobSourceError(f"The laser PC couldn't sign in to the website ({r.status_code})")
        s = r.json()
        return {"access_token": s["access_token"], "refresh_token": s.get("refresh_token", ""),
                "expires_in": s.get("expires_in", 3600)}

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

    # the laser's approval setting comes embedded with each job row (jobs.machine_id -> machines)
    _APPROVAL_COLUMNS = "approved_at,machine:machines(require_approval)"

    @staticmethod
    def _needs_approval(row: dict[str, Any]) -> bool:
        return bool((row.get("machine") or {}).get("require_approval")) and not row.get("approved_at")

    # ------------------------------------------------------------------ JobSource

    def list_queued(self) -> list[QueuedJob]:
        r = self._request("GET", "/rest/v1/jobs", params={
            "select": "id,name,queued_at,queue_position,est_seconds,error,note,"
                      "owner:profiles!jobs_owner_id_fkey(email,full_name),material:materials(name),"
                      + self._APPROVAL_COLUMNS,
            "machine_id": f"eq.{self.machine_id}", "status": "eq.queued",
            "order": "queue_position.asc,queued_at.asc"})
        out = []
        for row in r.json():
            owner = row.get("owner") or {}
            out.append(QueuedJob(
                id=row["id"], name=row["name"],
                submitted_at=datetime.fromisoformat(row["queued_at"]) if row.get("queued_at") else None,
                submitted_by=owner.get("full_name") or owner.get("email"),
                est_seconds=row.get("est_seconds"),
                material=(row.get("material") or {}).get("name"),
                # jobs.note ("Edited at the laser") and the last run's stop note (in error)
                note=" · ".join(n for n in (row.get("note"), row.get("error")) if n) or None,
                position=datetime.fromisoformat(row["queue_position"]) if row.get("queue_position") else None,
                needs_approval=self._needs_approval(row)))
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
            "select": "status,stop_requested,note," + self._APPROVAL_COLUMNS, "id": f"eq.{job_id}"})
        rows = r.json()
        if not rows:
            return RemoteFlags(canceled=True)  # deleted by a teacher
        return RemoteFlags(canceled=rows[0]["status"] == "canceled",
                           stop_requested=bool(rows[0]["stop_requested"]),
                           note=rows[0].get("note"),
                           needs_approval=self._needs_approval(rows[0]))

    def approve(self, job_id: str) -> None:
        # public.set_job_approval: the machine account may call it; the kiosk checked the PIN
        self._request("POST", "/rest/v1/rpc/set_job_approval", json={"job": job_id, "approved": True})

    def requeue_stopped(self, job_id: str, note: str) -> None:
        self._started.discard(job_id)
        # queued_at is untouched, so it goes back to the front; stop_requested must be cleared
        # or the next run would be stopped straight away
        self._update_job(job_id, {"status": "queued", "progress": 0, "stop_requested": False,
                                  "started_at": None, "error": note},
                         only_status=("loaded", "running", "paused"))

    def requeue(self, job_id: str) -> str:
        now = self._now()
        rows = self._update_job(job_id, {
            "status": "queued", "progress": 0, "stop_requested": False, "error": None,
            "started_at": None, "finished_at": None, "queued_at": now, "queue_position": now},
            only_status=("done", "failed", "canceled"))
        if not rows:
            raise JobSourceError("That job is no longer in the archive")
        self._thumbs.pop(job_id, None)
        return job_id

    def set_queue_position(self, job_id: str, position: datetime) -> None:
        rows = self._update_job(job_id, {"queue_position": position.isoformat()}, only_status=("queued",))
        if not rows:
            raise JobSourceError("That job is no longer in the queue")

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        params: list[tuple[str, str]] = [
            ("select", "id,name,status,finished_at,error,owner:profiles!jobs_owner_id_fkey(email,full_name),"
                       "material:materials(name)"),
            ("machine_id", f"eq.{self.machine_id}"), ("status", "in.(done,failed,canceled)"),
            ("order", "finished_at.desc.nullslast"), ("limit", str(ARCHIVE_LIMIT))]
        if since:
            params.append(("finished_at", f"gte.{since.isoformat()}"))
        if until:
            params.append(("finished_at", f"lt.{until.isoformat()}"))
        r = self._request("GET", "/rest/v1/jobs", params=params)
        out = []
        for row in r.json():
            owner = row.get("owner") or {}
            out.append(ArchivedJob(
                id=row["id"], name=row["name"], status=row["status"],
                finished_at=datetime.fromisoformat(row["finished_at"]) if row.get("finished_at") else None,
                submitted_by=owner.get("full_name") or owner.get("email"), error=row.get("error"),
                material=(row.get("material") or {}).get("name")))
        return out

    def _row(self, job_id: str, select: str) -> dict[str, Any] | None:
        rows = self._request("GET", "/rest/v1/jobs", params={"select": select, "id": f"eq.{job_id}"}).json()
        return rows[0] if rows else None

    def delete(self, job_id: str) -> None:
        row = self._row(job_id, "job_path,thumbnail_path,status")
        if row is None:
            raise JobSourceError("That job is already gone")
        self._started.discard(job_id)
        self._thumbs.pop(job_id, None)
        r = self._request("DELETE", "/rest/v1/jobs",
                          params={"id": f"eq.{job_id}", "status": "not.in.(running,paused)"},
                          headers={"Prefer": "return=representation"})
        if not r.json():
            raise JobSourceError("A running job can't be deleted; stop it first")
        # Files are best effort: an orphan file is harmless, a half-deleted queue is not.
        job_path = row.get("job_path")
        # the website stores the editor scene next to the job file (jobScenePath in queueModel.ts)
        scene_path = job_path[:-5] + ".scene.json" if job_path and job_path.endswith(".json") else None
        for bucket, key in (("jobs", job_path), ("jobs", scene_path), ("job-thumbs", row.get("thumbnail_path"))):
            if key:
                try:
                    self._request("DELETE", f"/storage/v1/object/{bucket}/{quote(key)}")
                except JobSourceError as e:
                    log.warning("could not delete %s/%s: %s", bucket, key, e)

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        if job_id in self._thumbs:
            return self._thumbs[job_id]
        try:
            row = self._row(job_id, "job_path,thumbnail_path")
            if row is None:
                return None
            if row.get("thumbnail_path"):
                r = self._request("GET", f"/storage/v1/object/job-thumbs/{quote(row['thumbnail_path'])}")
                thumb = (r.content, r.headers.get("content-type", "image/png"))
            else:  # queued before the web app saved thumbnails: draw it from the job file
                r = self._request("GET", f"/storage/v1/object/jobs/{quote(row['job_path'])}")
                thumb = (thumbnail_svg(r.json()).encode(), "image/svg+xml")
        except (JobSourceError, ValueError) as e:
            log.info("no thumbnail for %s: %s", job_id, e)
            return None
        if len(self._thumbs) > 200:
            self._thumbs.clear()
        self._thumbs[job_id] = thumb
        return thumb

    def publish_bed_size(self, width_mm: float, height_mm: float, calibrated_at: datetime) -> None:
        self._request("PATCH", "/rest/v1/machines", params={"id": f"eq.{self.machine_id}"},
                      json={"bed_width_mm": round(width_mm, 2), "bed_height_mm": round(height_mm, 2),
                            "bed_calibrated_at": calibrated_at.isoformat()})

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
