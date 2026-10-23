"""Agent + kiosk API end to end, with the firmware simulator in place of the laser."""

from __future__ import annotations

import json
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
    assert s["start_keys"] == ["Space", "F13"]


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


def test_stop_marks_failed_and_next_start_clears_stop(rig: Rig) -> None:
    queue(rig)
    rig.sim.hold = True  # machine "busy" so the job can't finish before we stop it
    assert rig.client.post("/api/start", headers=HDR).status_code == 200
    assert rig.client.post("/api/pause", headers=HDR).status_code == 200
    assert rig.agent.state.run_state == "paused"
    assert rig.client.post("/api/resume", headers=HDR).status_code == 200
    assert rig.client.post("/api/stop", headers=HDR).status_code == 200
    rig.sim.hold = False
    assert list((rig.folder / "failed").glob("coaster.*.error.txt"))
    rig.wait(lambda: rig.machine.status().stops == frozenset({"requested"}))

    queue(rig, "second.json")
    assert rig.agent.state.loaded is not None
    r = rig.client.post("/api/start", headers=HDR)  # leaves stop mode first
    assert r.status_code == 200, r.json()
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    assert list((rig.folder / "done").glob("second.*.json"))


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
