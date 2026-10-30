"""Shared drive watch folder: CombinedJobSource(web queue, WatchedFolderJobSource)."""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from greenhill_agent import jobsource
from greenhill_agent.__main__ import build_source
from greenhill_agent.agent import Agent
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.jobsource import (ArchivedJob, CombinedJobSource, JobSource, JobSourceError,
                                       QueuedJob, WatchedFolderJobSource)
from greenhill_agent.profile import MachineProfile

JOB = {"format": "greenhill-job", "version": 1, "name": "Coaster",
       "passes": [{"type": "cut", "speed": 600, "power": 80,
                   "polylines": [[[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]]}]}
T0 = 1_800_000_000.0  # file times used in tests (2027), all long settled


def at(t: float) -> datetime:
    return datetime.fromtimestamp(t, tz=timezone.utc)


class FakeWeb(JobSource):
    """The web queue, in memory: records which calls reached it."""

    supports_editing = True

    def __init__(self, jobs: list[QueuedJob] | None = None) -> None:
        self.jobs = jobs or []
        self.calls: list[tuple[str, Any]] = []

    def list_queued(self) -> list[QueuedJob]:
        return [j for j in self.jobs if ("claim", j.id) not in self.calls]

    def claim(self, job_id: str) -> dict[str, Any]:
        self.calls.append(("claim", job_id))
        return dict(JOB, name=job_id)

    def release(self, job_id: str) -> None:
        self.calls.append(("release", job_id))

    def report_progress(self, job_id: str, state: str, progress: float, message: str = "") -> None:
        self.calls.append(("progress", job_id))

    def mark_done(self, job_id: str) -> None:
        self.calls.append(("done", job_id))

    def mark_failed(self, job_id: str, reason: str) -> None:
        self.calls.append(("failed", job_id))

    def heartbeat(self, snapshot: dict[str, Any]) -> None:
        self.calls.append(("heartbeat", None))

    def recover_abandoned(self) -> list[str]:
        self.calls.append(("recover", None))
        return []

    def list_archive(self, since: datetime | None = None,
                     until: datetime | None = None) -> list[ArchivedJob]:
        return [ArchivedJob(id="w-old", name="old", status="done", finished_at=at(T0 + 50))]


def put(folder: Path, name: str, data: object, mtime: float = T0) -> Path:
    f = folder / name
    f.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")
    os.utime(f, (mtime, mtime))
    return f


def watched(folder: Path, **kw: Any) -> WatchedFolderJobSource:
    kw.setdefault("background", False)
    kw.setdefault("clock", lambda: T0 + 1000)
    return WatchedFolderJobSource(folder, **kw)


def wait_for(cond: Any, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


def test_queues_merge_by_time(tmp_path: Path) -> None:
    web = FakeWeb([QueuedJob(id="w1", name="web 1", submitted_at=at(T0 + 10), position=at(T0 + 10)),
                   QueuedJob(id="w2", name="web 2", submitted_at=at(T0 + 30), position=at(T0 + 30))])
    put(tmp_path, "b.greenhill-job.json", dict(JOB, name="Drive B"), T0 + 20)
    put(tmp_path, "a.greenhill-job.json", dict(JOB, name="Drive A"), T0 + 5)
    put(tmp_path, "c.greenhill-job.json", dict(JOB, name="Drive C"), T0 + 40)
    src = CombinedJobSource(web, watched(tmp_path))
    assert [(q.id, q.name) for q in src.list_queued()] == [
        ("drive:a.greenhill-job.json", "Drive A"), ("w1", "web 1"),
        ("drive:b.greenhill-job.json", "Drive B"), ("w2", "web 2"),
        ("drive:c.greenhill-job.json", "Drive C")]


def test_reordering_a_folder_job_sets_its_file_time(tmp_path: Path) -> None:
    web = FakeWeb([QueuedJob(id="w1", name="web 1", position=at(T0 + 10))])
    f = put(tmp_path, "a.json", JOB, T0 + 20)
    src = CombinedJobSource(web, watched(tmp_path))
    src.set_queue_position("drive:a.json", at(T0 + 5))
    assert f.stat().st_mtime == pytest.approx(T0 + 5)
    assert [q.id for q in src.list_queued()] == ["drive:a.json", "w1"]


def test_calls_are_routed_by_id(tmp_path: Path) -> None:
    web = FakeWeb([QueuedJob(id="w1", name="web 1", position=at(T0))])
    put(tmp_path, "a.json", JOB)
    put(tmp_path, "b.json", JOB)
    src = CombinedJobSource(web, watched(tmp_path))

    assert src.claim("w1")["name"] == "w1"
    assert src.claim("drive:a.json") == JOB
    assert src.claim("drive:b.json") == JOB
    assert [q.id for q in src.list_queued()] == []  # all three claimed
    src.report_progress("w1", "running", 0.5)
    src.report_progress("drive:a.json", "running", 0.5)
    src.mark_done("w1")
    src.mark_done("drive:a.json")
    src.mark_failed("drive:b.json", "Hit the X limit")
    assert web.calls == [("claim", "w1"), ("progress", "w1"), ("done", "w1")]

    wait_for(lambda: not (tmp_path / "a.json").exists() and not (tmp_path / "b.json").exists())
    assert len(list((tmp_path / "done").glob("a.*.json"))) == 1
    wait_for(lambda: len(list((tmp_path / "failed").glob("b.*.error.txt"))) == 1)
    err = next((tmp_path / "failed").glob("b.*.error.txt")).read_text(encoding="utf-8")
    assert err.strip() == "Hit the X limit"
    assert src.list_queued() == []

    src.heartbeat({})
    src.recover_abandoned()
    assert web.calls[-2:] == [("heartbeat", None), ("recover", None)]


def test_archive_merges_and_requeue_keeps_the_prefix(tmp_path: Path) -> None:
    web = FakeWeb()
    put(tmp_path, "a.json", JOB)
    src = CombinedJobSource(web, watched(tmp_path))
    src.claim("drive:a.json")
    src.mark_done("drive:a.json")
    wait_for(lambda: list((tmp_path / "done").glob("*.json")))
    arch = src.list_archive()
    assert {a.id.split("/")[0] for a in arch} == {"w-old", "drive:done"}
    drive_id = next(a.id for a in arch if a.id.startswith("drive:"))
    assert src.thumbnail(drive_id) is not None
    new_id = src.requeue(drive_id)
    assert new_id == "drive:a.json"
    # just touched by us, so it doesn't wait out the half-written check
    assert [q.id for q in src.list_queued()] == ["drive:a.json"]


def test_approval_reaches_the_web_queue_only(tmp_path: Path) -> None:
    class ApprovingWeb(FakeWeb):
        def approve(self, job_id: str) -> None:
            self.calls.append(("approve", job_id))

    web = ApprovingWeb([QueuedJob(id="w1", name="web 1", position=at(T0), needs_approval=True)])
    put(tmp_path, "a.json", JOB, T0 + 5)
    src = CombinedJobSource(web, watched(tmp_path))
    assert [(q.id, q.needs_approval) for q in src.list_queued()] == [
        ("w1", True), ("drive:a.json", False)]
    src.approve("w1")
    assert web.calls == [("approve", "w1")]
    with pytest.raises(JobSourceError):
        src.approve("drive:a.json")


def test_folder_jobs_are_not_editable(tmp_path: Path) -> None:
    src = CombinedJobSource(FakeWeb(), watched(tmp_path))
    assert src.supports_editing
    assert src.can_edit("0b6c-uuid")
    assert not src.can_edit("drive:a.json")


def test_only_settled_files_are_listed(tmp_path: Path) -> None:
    now = [T0 + 1000]
    src = watched(tmp_path, clock=lambda: now[0])
    put(tmp_path, "copying.json", '{"format": "greenhill-job", "name": "Half', now[0] - 0.5)
    assert src.list_queued() == []  # modified half a second ago: maybe still being copied
    now[0] += 5
    assert src.list_queued() == []  # settled but unreadable: ignored, not loaded
    put(tmp_path, "copying.json", dict(JOB, name="Whole"), now[0] - 3)  # the copy finished
    assert [q.name for q in src.list_queued()] == ["Whole"]


def test_non_job_files_are_ignored_and_logged_once(tmp_path: Path,
                                                   caplog: pytest.LogCaptureFixture) -> None:
    put(tmp_path, "settings.json", {"theme": "dark"})
    put(tmp_path, "broken.json", "{nope")
    put(tmp_path, "list.json", [1, 2, 3])
    put(tmp_path, "job.json", JOB)
    (tmp_path / "notes.txt").write_text("hi", encoding="utf-8")
    src = watched(tmp_path)
    with caplog.at_level(logging.WARNING, logger="greenhill_agent.jobsource"):
        for _ in range(3):
            assert [q.id for q in src.list_queued()] == ["job.json"]
    ignored = [r.getMessage() for r in caplog.records if "ignoring" in r.getMessage()]
    assert len(ignored) == 3  # one per bad file, not one per poll
    with pytest.raises(JobSourceError, match="not a greenhill-job"):
        src.claim("settings.json")


def test_unreachable_folder_keeps_the_web_queue(tmp_path: Path) -> None:
    web = FakeWeb([QueuedJob(id="w1", name="web 1", position=at(T0))])
    drive = watched(tmp_path / "not-mounted")
    src = CombinedJobSource(web, drive)
    assert [q.id for q in src.list_queued()] == ["w1"]
    assert src.status_note() == "Shared drive folder not reachable"
    assert src.list_archive()[0].id == "w-old"
    (tmp_path / "not-mounted").mkdir()  # the drive comes back
    put(tmp_path / "not-mounted", "a.json", JOB)
    assert [q.id for q in src.list_queued()] == ["w1", "drive:a.json"]
    assert src.status_note() is None


def test_hung_drive_never_blocks_for_long(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    put(tmp_path, "a.json", JOB)
    drive = WatchedFolderJobSource(tmp_path, op_timeout=0.3, list_wait=0.05, scan_seconds=0,
                                   clock=lambda: T0 + 1000)
    assert [q.id for q in drive.list_queued()] == ["a.json"]  # healthy: fresh at once

    release = threading.Event()
    monkeypatch.setattr(Path, "is_dir", lambda self: release.wait(10) or True)
    monkeypatch.setattr(Path, "read_text", lambda self, **kw: release.wait(10) and "")
    src = CombinedJobSource(FakeWeb([QueuedJob(id="w1", name="web 1", position=at(T0 + 9))]), drive)
    t = time.monotonic()
    assert [q.id for q in src.list_queued()] == ["drive:a.json", "w1"]  # last good listing
    assert time.monotonic() - t < 0.25
    time.sleep(0.35)
    src.list_queued()
    assert src.status_note() == "Shared drive folder not reachable"
    t = time.monotonic()
    with pytest.raises(JobSourceError, match="not responding"):
        src.claim("drive:a.json")
    assert time.monotonic() - t < 1.0
    assert src.thumbnail("drive:a.json") is None
    release.set()


def test_read_only_drive_hides_finished_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    put(tmp_path, "a.json", JOB)
    src = CombinedJobSource(FakeWeb(), watched(tmp_path))
    src.claim("drive:a.json")

    def refuse(*a: Any) -> None:
        raise PermissionError("read-only")

    monkeypatch.setattr(jobsource.shutil, "move", refuse)
    src.mark_done("drive:a.json")  # never raises, never blocks
    wait_for(lambda: src.status_note() is not None)
    assert "read-only" in (src.status_note() or "")
    assert (tmp_path / "a.json").exists()
    assert src.list_queued() == []  # already ran: never offered again
    with pytest.raises(JobSourceError, match="already run"):
        src.claim("drive:a.json")
    put(tmp_path, "a.json", dict(JOB, name="New version"), T0 + 60)  # replaced: a new job
    assert [q.name for q in src.list_queued()] == ["New version"]


def test_stopped_folder_job_returns_with_a_note(tmp_path: Path) -> None:
    put(tmp_path, "a.json", JOB)
    src = CombinedJobSource(FakeWeb(), watched(tmp_path))
    src.claim("drive:a.json")
    src.requeue_stopped("drive:a.json", "Stopped at the laser")
    assert [(q.id, q.note) for q in src.list_queued()] == [("drive:a.json", "Stopped at the laser")]


def test_kiosk_view_tags_and_edit_links(tmp_path: Path) -> None:
    web = FakeWeb([QueuedJob(id="w1", name="web 1", position=at(T0 + 10))])
    put(tmp_path, "a.json", JOB)
    src = CombinedJobSource(web, watched(tmp_path / "gone"))
    agent = Agent(DriveboardMachine(lambda: SimulatedDriveboard(), reset_on_connect=False), src,
                  MachineProfile(), auto_load=False, recover_abandoned=False)
    agent.refresh_queue()
    assert agent.snapshot()["source_note"] == "Shared drive folder not reachable"

    src.watched = watched(tmp_path)
    agent.refresh_queue()
    snap = agent.snapshot()
    assert snap["source_note"] is None
    queue = {q["id"]: q for q in snap["queue"]}
    assert queue["w1"]["edit_url"] and queue["w1"]["edit_url"].endswith("job=w1")
    assert queue["drive:a.json"]["edit_url"] is None
    agent.load("drive:a.json")  # loading never starts anything
    assert agent.state.run_state == "idle"
    assert agent.snapshot()["job"]["edit_url"] is None
    page = (Path(jobsource.__file__).with_name("kiosk.html")).read_text(encoding="utf-8")
    assert f'startsWith("{CombinedJobSource.PREFIX}")' in page and "Shared drive" in page


def test_profile_and_build_source(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="watch_folder"):
        MachineProfile.from_dict({"job_source": {"type": "folder", "watch_folder": str(tmp_path)}})
    js = {"type": "supabase", "supabase_url": "https://x.supabase.co", "supabase_anon_key": "k",
          "machine_email": "m@example.org", "machine_password": "p"}
    assert not isinstance(build_source(MachineProfile.from_dict({"job_source": js})),
                          CombinedJobSource)
    missing = tmp_path / "offline-share"
    src = build_source(MachineProfile.from_dict({"job_source": dict(js, watch_folder=str(missing))}))
    assert isinstance(src, CombinedJobSource) and src.watched.folder == missing
    assert not missing.exists()  # never created: it may be a network drive that's offline
