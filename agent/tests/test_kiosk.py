"""Agent + kiosk API end to end, with the firmware simulator in place of the laser."""

from __future__ import annotations

import dataclasses
import json
import os
import time
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from greenhill_agent.agent import Agent, AgentError
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.jobsource import LocalFolderJobSource
from greenhill_agent.kiosk import create_app, serve
from greenhill_agent.profile import MachineProfile

HDR = {"X-Greenhill-Kiosk": "1"}
JOB = {"format": "greenhill-job", "version": 1, "name": "Coaster",
       "passes": [{"type": "cut", "speed": 600, "power": 80,
                   "polylines": [[[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]]}]}


class Rig:
    def __init__(self, folder: Path) -> None:
        self.sim = SimulatedDriveboard()
        self.machine = DriveboardMachine(lambda: self.sim, reset_on_connect=False)
        self.machine.connect()  # real background thread, simulated firmware
        self.source = LocalFolderJobSource(folder)
        self.agent = Agent(self.machine, self.source, MachineProfile())
        self.client = TestClient(create_app(self.agent), base_url="http://127.0.0.1:8765",
                                 client=("127.0.0.1", 50000))
        self.folder = folder

    def wait(self, cond, timeout: float = 5.0) -> None:  # type: ignore[no-untyped-def]
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.agent.tick()
            if cond():
                return
            time.sleep(0.02)
        raise AssertionError("timed out; state: " + json.dumps(self.agent.snapshot(), default=str))

    def ready(self) -> bool:
        return not self.agent.start_blockers() or self.agent.start_blockers() == ["No job loaded"]


@pytest.fixture
def rig(tmp_path: Path) -> Iterator[Rig]:
    r = Rig(tmp_path)
    r.wait(lambda: r.machine.status().ready)
    yield r
    r.machine.close()


def queue(rig: Rig, name: str = "coaster.json", data: object = JOB) -> None:
    (rig.folder / name).write_text(json.dumps(data), encoding="utf-8")
    rig.agent.refresh_queue()


def test_page_and_state(rig: Rig) -> None:
    r = rig.client.get("/")
    assert r.status_code == 200 and "START" in r.text and "X-Greenhill-Kiosk" in r.text
    s = rig.client.get("/api/state").json()
    assert s["machine"]["connected"] and s["job"] is None
    assert s["start_blockers"] == ["No job loaded"]
    assert s["start_keys"] == []


def test_start_requires_loaded_job(rig: Rig) -> None:
    r = rig.client.post("/api/start", headers=HDR)
    assert r.status_code == 409 and "No job loaded" in r.json()["error"]


def test_full_run_moves_job_to_done(rig: Rig) -> None:
    queue(rig)
    s = rig.client.get("/api/state").json()
    assert s["job"]["name"] == "Coaster" and s["job"]["est_time"]
    assert s["start_blockers"] == []
    r = rig.client.post("/api/start", headers=HDR)
    assert r.status_code == 200, r.json()
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    assert list((rig.folder / "done").glob("coaster.*.json"))
    assert "Finished" in rig.agent.state.message
    lines = [e for e in rig.sim.state.executed if e[0] == "line"]
    assert lines[-1][1] == (0.0, 0.0, 0.0)


def test_start_blocked_when_door_open(rig: Rig) -> None:
    queue(rig)
    rig.sim.door_open = True
    rig.wait(lambda: rig.machine.status().door_open)
    r = rig.client.post("/api/start", headers=HDR)
    assert r.status_code == 409 and "Door is open" in r.json()["error"]
    assert rig.agent.state.run_state == "idle"


def test_stopped_job_goes_back_to_the_queue_and_next_start_clears_stop(rig: Rig) -> None:
    queue(rig)
    rig.sim.hold = True  # machine "busy" so the job can't finish before we stop it
    assert rig.client.post("/api/start", headers=HDR).status_code == 200
    assert rig.client.post("/api/pause", headers=HDR).status_code == 200
    assert rig.agent.state.run_state == "paused"
    assert rig.client.post("/api/resume", headers=HDR).status_code == 200
    assert rig.client.post("/api/stop", headers=HDR).status_code == 200
    rig.sim.hold = False
    assert not (rig.folder / "failed").exists() or not list((rig.folder / "failed").iterdir())
    assert (rig.folder / "coaster.json").exists()
    assert "back in the queue" in rig.agent.state.message
    rig.wait(lambda: rig.machine.status().stops == frozenset({"requested"}))

    rig.agent.auto_load = False
    rig.agent.refresh_queue()
    entry = rig.client.get("/api/state").json()["queue"][0]
    assert entry["id"] == "coaster.json" and "Stopped at the laser" in entry["note"]
    rig.client.post("/api/load/coaster.json", headers=HDR)
    r = rig.client.post("/api/start", headers=HDR)  # leaves stop mode first
    assert r.status_code == 200, r.json()
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    assert list((rig.folder / "done").glob("coaster.*.json"))


def test_invalid_job_is_rejected_with_message(rig: Rig) -> None:
    bad = dict(JOB, passes=[dict(JOB["passes"][0], power=300)])
    queue(rig, "bad.json", bad)
    assert rig.agent.state.loaded is None
    assert "power" in rig.agent.state.message
    assert list((rig.folder / "failed").glob("bad.*.error.txt"))


def test_load_and_unload_via_api(rig: Rig) -> None:
    rig.agent.auto_load = False
    queue(rig, "a.json")
    queue(rig, "b.json", dict(JOB, name="Bee"))
    assert rig.agent.state.loaded is None
    r = rig.client.post("/api/load/b.json", headers=HDR)
    assert r.status_code == 200 and r.json()["state"]["job"]["name"] == "Bee"
    assert rig.client.post("/api/unload", headers=HDR).status_code == 200
    assert rig.agent.state.loaded is None
    assert rig.client.post("/api/load/..%2Fx.json", headers=HDR).status_code in (404, 409)


def test_post_without_kiosk_header_is_refused(rig: Rig) -> None:
    queue(rig)
    r = rig.client.post("/api/start")
    assert r.status_code == 403
    assert rig.agent.state.run_state == "idle"


def test_non_loopback_client_is_refused(rig: Rig) -> None:
    remote = TestClient(create_app(rig.agent), base_url="http://127.0.0.1:8765",
                        client=("10.0.0.5", 50000))
    assert remote.get("/api/state").status_code == 403
    assert remote.post("/api/start", headers=HDR).status_code == 403


def test_foreign_host_header_is_refused(rig: Rig) -> None:
    """DNS rebinding: a page on evil.example resolving to 127.0.0.1."""
    r = rig.client.post("/api/start", headers={**HDR, "host": "evil.example:8765"})
    assert r.status_code == 403


def test_serve_refuses_non_loopback_bind(rig: Rig) -> None:
    with pytest.raises(SystemExit, match="non-loopback"):
        serve(rig.agent, "0.0.0.0", 8765)


def test_cannot_load_while_running(rig: Rig) -> None:
    queue(rig)
    rig.sim.hold = True
    rig.agent.start()
    with pytest.raises(AgentError):
        rig.agent.load("coaster.json")
    with pytest.raises(AgentError):
        rig.agent.home()
    rig.agent.stop()


def test_loaded_job_shows_who_sent_it(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    rig.agent.auto_load = False
    queue(rig, "a.json")
    real = rig.source.list_queued
    monkeypatch.setattr(rig.source, "list_queued", lambda: [
        dataclasses.replace(q, submitted_by="Ada Lovelace") for q in real()])
    rig.agent.refresh_queue()
    s = rig.client.get("/api/state").json()
    assert s["queue"][0]["submitted_by"] == "Ada Lovelace"
    r = rig.client.post("/api/load/a.json", headers=HDR)
    assert r.json()["state"]["job"]["submitted_by"] == "Ada Lovelace"


def head(rig: Rig) -> tuple[float, float]:
    pos = rig.machine.status().pos
    return round(pos[0], 1), round(pos[1], 1)


def test_click_to_move_and_jog_with_laser_off(rig: Rig) -> None:
    r = rig.client.post("/api/move?x=100&y=50", headers=HDR)
    assert r.status_code == 200, r.text
    rig.wait(lambda: head(rig) == (100.0, 50.0) and rig.machine.status().ready)
    assert rig.client.post("/api/jog?dx=10&dy=-20", headers=HDR).status_code == 200
    rig.wait(lambda: head(rig) == (110.0, 30.0) and rig.machine.status().ready)
    # laser off, at the seek rate
    lines = [e for e in rig.sim.state.executed if e[0] == "line"]
    assert lines and all(e[3] == 0 and e[2] == 6000 for e in lines), lines


def test_moves_are_clamped_to_the_bed(rig: Rig) -> None:
    rig.client.post("/api/move?x=5000&y=-30", headers=HDR)
    rig.wait(lambda: head(rig) == (1220.0, 0.0) and rig.machine.status().ready)


def test_quick_jogs_add_up(rig: Rig) -> None:
    for _ in range(3):
        assert rig.client.post("/api/jog?dx=10", headers=HDR).status_code == 200
    rig.wait(lambda: head(rig) == (30.0, 0.0) and rig.machine.status().ready)


def test_cannot_move_while_running(rig: Rig) -> None:
    queue(rig)
    rig.wait(lambda: rig.ready())
    assert rig.client.post("/api/start", headers=HDR).status_code == 200
    r = rig.client.post("/api/move?x=10&y=10", headers=HDR)
    assert r.status_code == 409 and "while a job is running" in r.json()["error"]


def test_move_requires_post_header(rig: Rig) -> None:
    assert rig.client.post("/api/move?x=10&y=10").status_code == 403



def test_thumbnail_and_bed_preview(rig: Rig) -> None:
    rig.agent.auto_load = False
    queue(rig, "a.json")
    r = rig.client.get("/api/thumb/a.json")
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/svg+xml")
    assert b"<path" in r.content
    assert rig.client.get("/api/loaded.svg").status_code == 404
    rig.client.post("/api/load/a.json", headers=HDR)
    r = rig.client.get("/api/loaded.svg")
    assert r.status_code == 200 and b'viewBox="0 0 1220 610"' in r.content
    assert rig.client.get("/api/thumb/a.json").status_code == 200  # claimed: drawn from memory
    assert rig.client.get("/api/thumb/nope.json").status_code == 404


def test_finished_jobs_appear_in_archive_and_can_be_deleted(rig: Rig) -> None:
    queue(rig)
    rig.wait(lambda: rig.ready())
    rig.client.post("/api/start", headers=HDR)
    rig.wait(lambda: rig.agent.state.run_state == "idle" and rig.agent.state.loaded is None)
    jobs = rig.client.get("/api/archive").json()["jobs"]
    assert len(jobs) == 1 and jobs[0]["status"] == "done" and jobs[0]["name"] == "Coaster"
    archived = jobs[0]["id"]
    assert archived.startswith("done/")
    assert rig.client.get("/api/thumb/" + archived).status_code == 200
    future = "2999-01-01T00:00:00Z"
    assert rig.client.get(f"/api/archive?since={future}").json()["jobs"] == []
    assert rig.client.post("/api/delete/" + archived, headers=HDR).status_code == 200
    assert rig.client.get("/api/archive").json()["jobs"] == []
    assert rig.client.post("/api/delete/done/..%2F..%2Fx.json", headers=HDR).status_code in (404, 409)


def test_delete_queued_and_loaded_jobs_but_not_running(rig: Rig) -> None:
    rig.agent.auto_load = False
    queue(rig, "a.json")
    queue(rig, "b.json")
    assert rig.client.post("/api/delete/a.json", headers=HDR).status_code == 200
    assert not (rig.folder / "a.json").exists()
    rig.client.post("/api/load/b.json", headers=HDR)
    assert rig.client.post("/api/delete/b.json", headers=HDR).status_code == 200  # unloads first
    assert rig.agent.state.loaded is None and not (rig.folder / "b.json").exists()
    queue(rig, "c.json")
    rig.client.post("/api/load/c.json", headers=HDR)
    rig.wait(lambda: not rig.agent.start_blockers())
    rig.client.post("/api/start", headers=HDR)
    r = rig.client.post("/api/delete/c.json", headers=HDR)
    assert r.status_code == 409 and "Stop the job" in r.json()["error"]


def test_queue_entries_carry_estimate_and_material(rig: Rig) -> None:
    rig.agent.auto_load = False
    queue(rig, "a.json")
    entry = rig.client.get("/api/state").json()["queue"][0]
    assert set(entry) >= {"est_seconds", "est_time", "material", "submitted_by"}


def run_one(rig: Rig, name: str = "coaster.json") -> str:
    """Queue, load, run to done; returns the archived id."""
    rig.agent.auto_load = False
    queue(rig, name)
    rig.client.post(f"/api/load/{name}", headers=HDR)
    rig.wait(lambda: not rig.agent.start_blockers())
    rig.client.post("/api/start", headers=HDR)
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    return rig.client.get("/api/archive").json()["jobs"][0]["id"]


def test_archived_job_can_be_put_back_in_the_queue(rig: Rig) -> None:
    archived = run_one(rig)
    queue(rig, "other.json")
    assert rig.client.post("/api/requeue/" + archived, headers=HDR).status_code == 200
    ids = [q["id"] for q in rig.client.get("/api/state").json()["queue"]]
    assert ids == ["other.json", "coaster.json"]  # end of the line, archive timestamp dropped
    assert rig.client.get("/api/archive").json()["jobs"] == []
    r = rig.client.post("/api/requeue/coaster.json", headers=HDR)
    assert r.status_code == 409


def test_archived_job_dropped_on_the_box_is_loaded(rig: Rig) -> None:
    archived = run_one(rig)
    (rig.folder / "coaster.json").write_text(json.dumps(JOB))  # a same-named job is waiting
    r = rig.client.post(f"/api/requeue/{archived}?load=true", headers=HDR)
    assert r.status_code == 200, r.json()
    assert r.json()["state"]["job"]["id"] == "coaster-2.json"



def test_queue_can_be_reordered_at_the_kiosk(rig: Rig) -> None:
    rig.agent.auto_load = False
    for n, name in enumerate(["a.json", "b.json", "c.json"]):
        queue(rig, name)
        t = 1_700_000_000 + n * 60
        os.utime(rig.folder / name, (t, t))
    rig.agent.refresh_queue()
    ids = lambda: [q["id"] for q in rig.client.get("/api/state").json()["queue"]]  # noqa: E731
    assert ids() == ["a.json", "b.json", "c.json"]
    assert rig.client.post("/api/reorder/c.json?to=0", headers=HDR).status_code == 200
    assert ids() == ["c.json", "a.json", "b.json"]
    assert rig.client.post("/api/reorder/c.json?to=1", headers=HDR).status_code == 200
    assert ids() == ["a.json", "c.json", "b.json"]
    assert rig.client.post("/api/reorder/a.json?to=9", headers=HDR).status_code == 200
    assert ids() == ["c.json", "b.json", "a.json"]
    assert rig.client.post("/api/reorder/nope.json?to=0", headers=HDR).status_code == 409


def test_folder_jobs_are_never_subject_to_approval(rig: Rig) -> None:
    rig.agent.profile = dataclasses.replace(rig.agent.profile, firmware_pin="4321")
    queue(rig)
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is not None  # loaded straight away: no approval step
    assert "teacher approval" not in " ".join(rig.agent.start_blockers())
    rig.agent.unload()
    rig.agent.refresh_queue()
    r = rig.client.post("/api/approve/coaster.json", headers=HDR, json={"pin": "4321"})
    assert r.status_code == 409 and "need approval" in r.json()["error"]
