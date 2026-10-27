"""Simulated limit switches, Initialize bed, soft limits, the fit check, Trace boundary,
limit recovery (homing and the future firmware back-off), and the kiosk edit flow."""

from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from greenhill_agent import ops
from greenhill_agent.agent import REPLACED_NOTE, Agent, AgentError
from greenhill_agent.calibration import BedCalibration, CalibrationStore
from greenhill_agent.driveboard import protocol as p
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.fit import fit_to_bed
from greenhill_agent.jobsource import LocalFolderJobSource
from greenhill_agent.kiosk import create_app
from greenhill_agent.profile import MachineProfile

from test_supabase_source import FakeSupabase, make_source

HDR = {"X-Greenhill-Kiosk": "1"}


def cut_job(*lines: list[list[float]], name: str = "Coaster") -> dict[str, Any]:
    return {"format": "greenhill-job", "version": 1, "name": name,
            "passes": [{"type": "cut", "speed": 600, "power": 80, "polylines": list(lines)}]}


SQUARE = [[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]


class Recorder(LocalFolderJobSource):
    """Folder source that remembers what was published."""

    def __init__(self, folder: Path) -> None:
        super().__init__(folder)
        self.published: list[tuple[float, float, datetime]] = []

    def publish_bed_size(self, width_mm: float, height_mm: float, calibrated_at: datetime) -> None:
        self.published.append((width_mm, height_mm, calibrated_at))


class Rig:
    def __init__(self, folder: Path, *, profile: MachineProfile | None = None,
                 sim: SimulatedDriveboard | None = None, cal: BedCalibration | None = None,
                 source: Any = None, backoff: bool | None = None, connect: bool = True) -> None:
        self.sim = sim or SimulatedDriveboard()
        self.machine = DriveboardMachine(lambda: self.sim, reset_on_connect=False,
                                         status_interval=0.03, limit_backoff=backoff)
        self.store = CalibrationStore(folder / "calibration.local.json")
        if cal is not None:
            self.store.save(cal)
        self.source = source or Recorder(folder)
        self.agent = Agent(self.machine, self.source, profile or MachineProfile(),
                           calibration=self.store, init_poll=0.01, auto_load=False)
        self.client = TestClient(create_app(self.agent), base_url="http://127.0.0.1:8766",
                                 client=("127.0.0.1", 50000))
        self.folder = folder
        if connect:
            self.machine.connect()
            self.wait(lambda: self.machine.status().ready and self.machine.status().firmware_version)

    def wait(self, cond, timeout: float = 10.0) -> None:  # type: ignore[no-untyped-def]
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.agent.tick()
            if cond():
                return
            time.sleep(0.01)
        raise AssertionError("timed out; state: " + json.dumps(self.agent.snapshot(), default=str))

    def home(self) -> None:
        self.agent.home()
        self.wait(lambda: self.agent.snapshot()["homed"])

    def queue(self, data: dict[str, Any], name: str = "job.json") -> None:
        (self.folder / name).write_text(json.dumps(data), encoding="utf-8")
        self.agent.refresh_queue()

    def idle(self) -> bool:
        st = self.machine.status()
        return self.machine.job_finished() and self.agent._activity is None and st.ready

    def close(self) -> None:
        self.agent._abort_init.set()
        self.machine.close()


@pytest.fixture
def rigs(tmp_path: Path) -> Iterator[Any]:
    made: list[Rig] = []

    def make(**kw: Any) -> Rig:
        sub = tmp_path / f"rig{len(made)}"
        sub.mkdir()
        r = Rig(sub, **kw)
        made.append(r)
        return r

    yield make
    for r in made:
        r.close()


def lines(sim: SimulatedDriveboard) -> list[tuple]:
    return [e for e in sim.state.executed if e[0] == "line"]


# ------------------------------------------------------------------ simulator switches

def sim_machine(sim: SimulatedDriveboard, **kw: Any) -> DriveboardMachine:
    m = DriveboardMachine(lambda: sim, reset_on_connect=False, status_interval=0.03, **kw)
    m.connect()
    return m


def wait_for(cond, timeout: float = 5.0) -> None:  # type: ignore[no-untyped-def]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if cond():
            return
        time.sleep(0.01)
    raise AssertionError("timed out")


def test_sim_trips_x2_and_reports_code_and_position() -> None:
    sim = SimulatedDriveboard(travel=(1226, 616))
    m = sim_machine(sim)
    try:
        wait_for(lambda: m.status().ready)
        m.run([ops.SetIntensity(0), ops.SetFeedrate(600), ops.Move(1300, 100)])
        wait_for(m.job_finished)
        st = m.status()
        assert sim.stop_code == p.ERROR_LIMIT_HIT_X2
        assert st.stops == frozenset({"x2"}) and st.limit_hit
        assert st.pos[0] == pytest.approx(1226, abs=1e-3)
        assert st.pos[1] == pytest.approx(100 * 1226 / 1300, abs=1e-3)  # stopped part way
    finally:
        m.close()


def test_sim_trips_y2_and_x1() -> None:
    sim = SimulatedDriveboard(travel=(1226, 616))
    m = sim_machine(sim)
    try:
        m.run([ops.Move(0, 700)])
        wait_for(lambda: m.job_finished() and m.status().stops)
        assert m.status().stops == frozenset({"y2"}) and m.status().pos[1] == pytest.approx(616)
        assert m.recover_from_limit()
        wait_for(lambda: m.job_finished() and not m.status().stops)
        m.run([ops.Move(-20, 0)])  # home switch is 5 mm behind the table origin
        wait_for(lambda: m.job_finished() and m.status().stops)
        assert m.status().stops == frozenset({"x1"}) and m.status().pos[0] == pytest.approx(-5)
    finally:
        m.close()


def test_todays_firmware_cannot_move_off_a_switch_only_homing_can() -> None:
    sim = SimulatedDriveboard()
    m = sim_machine(sim)
    try:
        m.run([ops.Move(1300, 0)])
        wait_for(lambda: m.job_finished() and m.status().stops)
        m.clear_stop()
        wait_for(lambda: m.status().ready and "requested" not in m.status().stops)
        m.run([ops.Move(1000, 0)])  # away from the switch: still trips (any direction)
        wait_for(lambda: m.job_finished() and m.status().stops)
        assert m.status().stops == frozenset({"x2"}) and m.status().pos[0] == pytest.approx(1226)
        assert m.recover_from_limit() and m.last_recovery == "homing"
        wait_for(lambda: m.job_finished())
        st = m.status()
        assert not st.stops and st.pos[:2] == (0.0, 0.0)
    finally:
        m.close()


def test_direction_aware_firmware_backs_off_in_place() -> None:
    """The planned firmware change: version >= 26 and the switch only stops motion toward it."""
    sim = SimulatedDriveboard(direction_aware_limits=True, version=26.01)
    m = sim_machine(sim)
    try:
        wait_for(lambda: m.status().firmware_version == "26.01")
        assert m.limit_backoff_supported()
        m.run([ops.Move(1300, 300)])
        wait_for(lambda: m.job_finished() and m.status().stops)
        assert m.recover_from_limit() and m.last_recovery == "backoff"
        wait_for(lambda: m.job_finished())
        st = m.status()
        assert not st.stops
        assert 1210 < st.pos[0] < 1226  # stepped back a few mm, not homed
        assert st.pos[1] == pytest.approx(300 * 1226 / 1300, abs=1e-3)
        back = [e for e in sim.state.executed if e[0] == "line"][1:]
        assert back and all(e[3] == 0 for e in back)  # laser off while backing off
    finally:
        m.close()


def test_backoff_not_used_on_todays_firmware_version() -> None:
    sim = SimulatedDriveboard(direction_aware_limits=True)  # reports 14.08
    m = sim_machine(sim)
    try:
        wait_for(lambda: m.status().firmware_version)
        assert not m.limit_backoff_supported()
        assert sim_machine is not None
    finally:
        m.close()


# ------------------------------------------------------------------ initialize bed

def test_initialize_bed_measures_and_saves(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(sim=SimulatedDriveboard(travel=(1226, 616)))
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.agent.initialize_bed()
    assert r.agent.snapshot()["activity"] == "calibrate"
    assert "Bed initialization is running" in r.agent.start_blockers()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    snap = r.agent.snapshot()
    assert "Bed initialized: 1224 x 614 mm" in snap["message"], snap["message"]
    assert snap["bed"] == [1224.0, 614.0] and snap["homed"]
    cal = snap["bed_calibration"]
    assert cal["measured_x_mm"] == pytest.approx(1226) and cal["measured_y_mm"] == pytest.approx(616)
    saved = json.loads((r.folder / "calibration.local.json").read_text())
    assert saved["width_mm"] == 1224.0 and saved["height_mm"] == 614.0
    assert [(w, h) for w, h, _ in r.source.published] == [(1224.0, 614.0)]
    assert not r.machine.status().stops and r.machine.status().pos[:2] == (0.0, 0.0)
    # sequence: fast to 90% at seekrate, then creep at 5% of seekrate, laser off throughout
    moves = lines(r.sim)
    assert all(e[3] == 0 for e in moves)
    fast = [e for e in moves if e[2] == 6000 and e[1][0] == pytest.approx(1098)]
    creep = [e for e in moves if e[2] == 300 and e[1][0] == pytest.approx(1226)]
    assert fast and creep
    assert any(e[2] == 6000 and e[1][1] == pytest.approx(549) for e in moves)
    assert any(e[2] == 300 and e[1][1] == pytest.approx(616) for e in moves)
    assert r.agent.state.loaded is not None  # the loaded job was refit, not dropped


def test_simulated_bed_size_is_never_published(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(sim=SimulatedDriveboard(travel=(1226, 616)))
    r.agent.publish_bed_size = False  # what run --simulate sets
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    assert r.agent.snapshot()["bed"] == [1224.0, 614.0]  # still used locally
    assert r.source.published == []


def test_initialize_bed_trip_during_fast_part_reports_and_saves_nothing(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(sim=SimulatedDriveboard(travel=(900, 616)))  # bed smaller than the profile's 1220
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    snap = r.agent.snapshot()
    assert snap["message_is_error"]
    assert "Hit the right-hand X limit at 900 mm, before 1098 mm" in snap["message"]
    assert "nothing was saved" in snap["message"]
    assert snap["bed_calibration"] is None and snap["bed"] == [1220, 610]
    assert not (r.folder / "calibration.local.json").exists() and not r.source.published
    r.wait(lambda: not r.machine.status().stops)  # recovered off the switch
    assert r.machine.status().pos[:2] == (0.0, 0.0)


def test_initialize_bed_carriage_misses_the_switch(rigs) -> None:  # type: ignore[no-untyped-def]
    sim = SimulatedDriveboard(travel=(1250, 616))  # switch further out than nominal + 20 mm
    r = rigs(sim=sim)
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    msg = r.agent.snapshot()["message"]
    assert "The carriage didn't press the X2 switch within 20 mm" in msg
    assert r.agent.snapshot()["bed_calibration"] is None
    assert max(e[1][0] for e in lines(sim)) == pytest.approx(1240)  # nominal 1220 + 20, no further


def test_initialize_bed_stop_aborts(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.sim.hold = True  # the first homing never finishes
    r.agent.initialize_bed()
    time.sleep(0.1)
    r.agent.stop()
    r.sim.hold = False
    r.wait(lambda: r.agent.snapshot()["activity"] is None)
    assert "Bed initialization stopped" in r.agent.snapshot()["message"]
    assert r.agent.snapshot()["bed_calibration"] is None


def test_initialize_bed_runs_with_the_lid_open(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(sim=SimulatedDriveboard(travel=(1226, 616)))
    r.sim.door_open = True
    r.wait(lambda: r.machine.status().door_open)
    assert r.client.post("/api/initialize-bed").status_code == 403  # kiosk header required
    assert r.client.post("/api/initialize-bed", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    assert "Bed initialized: 1224 x 614 mm" in r.agent.snapshot()["message"]
    assert all(e[3] == 0 for e in lines(r.sim))  # laser off throughout


def test_initialize_bed_refused_during_a_job(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.home()
    r.sim.hold = True
    r.agent.start()
    with pytest.raises(AgentError, match="while a job is running"):
        r.agent.initialize_bed()
    r.agent.stop()
    r.sim.hold = False


def test_calibration_file_is_loaded_and_used_everywhere(rigs) -> None:  # type: ignore[no-untyped-def]
    cal = BedCalibration.from_measurement(1226.04, 616.0, datetime(2026, 10, 26), 2.0)
    assert (cal.width_mm, cal.height_mm) == (1224.0, 614.0)
    r = rigs(cal=cal)
    again = CalibrationStore(r.folder / "calibration.local.json")
    assert again.current == cal
    snap = r.agent.snapshot()
    assert snap["bed"] == [1224.0, 614.0] and snap["profile_bed"] == [1220, 610]
    # soft limits: a move far past the edge stops at the effective bed, short of the switch
    r.agent.move_to(5000, 5000)
    r.wait(r.idle)
    assert lines(r.sim)[-1][1][:2] == (1224.0, 614.0) and not r.machine.status().stops
    r.agent.jog(50, 50)
    r.wait(r.idle)
    assert lines(r.sim)[-1][1][:2] == (1224.0, 614.0)
    # validation uses the effective bed too: 1223 is now in
    r.queue(cut_job([[10, 10], [1223, 10]]))
    r.agent.load("job.json")
    assert r.agent.state.loaded is not None and not r.agent.state.loaded.summary["fit_warning"]


def test_unreadable_calibration_falls_back_to_profile(tmp_path: Path) -> None:
    f = tmp_path / "c.json"
    f.write_text("{oops")
    assert CalibrationStore(f).current is None


# ------------------------------------------------------------------ fit check

def test_fit_shift_left_with_exact_message() -> None:
    job = cut_job([[100, 10], [1232, 10]])
    fit = fit_to_bed(job, 1220, 610)
    assert fit.dx == pytest.approx(-12) and fit.dy == 0
    assert fit.warning == ("This job went 12 mm past the right edge, so it was moved 12 mm left to "
                           "fit. It's OK to cut, but please fix the file.")
    assert fit.job["passes"][0]["polylines"][0] == [[88, 10], [1220, 10]]
    assert job["passes"][0]["polylines"][0] == [[100, 10], [1232, 10]]  # original untouched


def test_fit_negative_coordinates_and_both_axes() -> None:
    fit = fit_to_bed(cut_job([[-3.5, 300], [50, 615]]), 1220, 610)
    assert fit.dx == pytest.approx(3.5) and fit.dy == pytest.approx(-5)
    assert "3.5 mm past the left edge and 5 mm past the bottom edge" in fit.warning
    assert "moved 3.5 mm right and 5 mm up" in fit.warning
    fit = fit_to_bed(cut_job([[10, -2], [20, 5]]), 1220, 610)
    assert fit.dy == pytest.approx(2) and "past the top edge" in fit.warning and "2 mm down" in fit.warning


def test_fit_images_and_fills_move_too() -> None:
    job = {"format": "greenhill-job", "version": 1, "name": "x", "passes": [
        {"type": "engrave-fill", "speed": 1, "power": 1, "pxsize": 0.2,
         "polygons": [[[[1200, 0], [1225, 0], [1225, 5]]]]},
        {"type": "engrave-image", "speed": 1, "power": 1, "pxsize": 0.2,
         "images": [{"data": "data:image/png;base64,", "x": 1210, "y": 1, "width": 10, "height": 5}]}]}
    fit = fit_to_bed(job, 1220, 610)
    assert fit.dx == pytest.approx(-5)
    assert fit.job["passes"][0]["polygons"][0][0][1] == [1220, 0]
    assert fit.job["passes"][1]["images"][0]["x"] == pytest.approx(1205)


def test_fit_inside_bed_and_too_big_and_malformed() -> None:
    inside = cut_job([[0, 0], [1220, 610]])
    assert not fit_to_bed(inside, 1220, 610).moved
    big = fit_to_bed(cut_job([[0, 0], [1230, 10]]), 1220, 610)
    assert big.too_big and "1230 mm wide (the bed is 1220 mm)" in big.too_big and not big.moved
    tall = fit_to_bed(cut_job([[0, -5], [10, 700]]), 1220, 610)
    assert tall.too_big and "705 mm tall" in tall.too_big
    assert not fit_to_bed({"passes": [{"polylines": [["a", 1]]}]}, 1220, 610).moved
    assert not fit_to_bed([1, 2], 1220, 610).moved


def test_shifted_job_needs_a_trace_before_start(rigs) -> None:  # type: ignore[no-untyped-def]
    cal = BedCalibration.from_measurement(1226, 616, datetime(2026, 10, 26), 2.0)  # 1224 x 614
    r = rigs(cal=cal)
    r.queue(cut_job([[1000, 100], [1230, 100], [1230, 200], [1000, 200], [1000, 100]]))
    r.agent.load("job.json")
    job = r.agent.snapshot()["job"]
    assert job["shift"] == [-6.0, 0.0]
    assert job["fit_warning"].startswith("This job went 6 mm past the right edge")
    assert job["laser_bounds"] == [994, 100, 1224, 200]
    blockers = r.agent.start_blockers()
    assert any("Press Trace boundary" in b for b in blockers)
    with pytest.raises(AgentError, match="Home the machine first"):
        r.agent.trace_boundary()  # not homed since connecting
    r.home()
    before = len(lines(r.sim))
    assert r.client.post("/api/trace", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.snapshot()["traced"])
    traced = lines(r.sim)[before:]
    assert [e[1][:2] for e in traced] == [(994, 100), (1224, 100), (1224, 200), (994, 200), (994, 100)]
    assert all(e[3] == 0 and e[2] == 6000 for e in traced)  # laser off, seek rate
    assert r.agent.start_blockers() == []
    assert r.client.post("/api/start", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.state.run_state == "idle")
    cut = [e for e in lines(r.sim) if e[3] > 0]
    assert max(e[1][0] for e in cut) == pytest.approx(1224)  # cut where the trace showed


def test_too_big_job_is_blocked_with_plain_message(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.queue(cut_job([[0, 10], [1300, 10]]))
    r.agent.load("job.json")
    snap = r.agent.snapshot()
    assert snap["job"]["too_big"].startswith("This job is too big for the bed: 1300 mm wide")
    assert snap["job"]["too_big"] in snap["start_blockers"]
    assert snap["message_is_error"]
    assert "This job is too big for the bed" in snap["trace_blockers"]
    assert r.client.post("/api/start", headers=HDR).status_code == 409


def test_trace_refused_while_running_and_after_error(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.home()
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.sim.hold = True
    r.agent.start()
    with pytest.raises(AgentError, match="A job is running"):
        r.agent.trace_boundary()
    r.agent.stop()
    r.sim.hold = False


def test_trace_refused_after_a_firmware_error(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.home()
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.sim._request_stop(p.ERROR_INVALID_COMMAND)
    r.wait(lambda: "command" in r.machine.status().stops)
    with pytest.raises(AgentError, match="Recover or home"):
        r.agent.trace_boundary()


# ------------------------------------------------------------------ limit recovery

def test_limit_hit_during_jog_recovers_automatically(rigs) -> None:  # type: ignore[no-untyped-def]
    # profile bed bigger than the real travel and no calibration: a move can reach X2
    r = rigs(profile=MachineProfile(bed_width=1240, bed_height=620))
    r.home()
    r.agent.move_to(1235, 50)
    r.wait(lambda: r.agent.snapshot()["activity"] == "recover")
    r.wait(lambda: r.agent.snapshot()["activity"] is None and r.idle())
    snap = r.agent.snapshot()
    assert snap["message_is_warning"]
    assert snap["message"].startswith("Hit the right-hand X limit.")
    assert "went home to get off the switch" in snap["message"] and "carry on" in snap["message"]
    assert not snap["machine"]["stops"] and snap["homed"]
    assert snap["machine"]["pos"][:2] == [0.0, 0.0]


def test_limit_recovery_uses_backoff_when_firmware_supports_it(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(profile=MachineProfile(bed_width=1240, bed_height=640),
             sim=SimulatedDriveboard(direction_aware_limits=True, version=26.0))
    r.home()
    r.agent.move_to(100, 0)
    r.wait(r.idle)
    r.agent.move_to(100, 630)
    r.wait(lambda: r.agent.snapshot()["activity"] == "recover")
    r.wait(lambda: r.agent.snapshot()["activity"] is None and r.idle())
    snap = r.agent.snapshot()
    assert snap["message"].startswith("Hit the front Y limit.") and "moved back off the switch" in snap["message"]
    assert 600 < snap["machine"]["pos"][1] < 616 and snap["machine"]["pos"][0] == pytest.approx(100)
    assert snap["homed"]  # position kept


def test_switch_pressed_at_connect_is_not_moved_automatically(rigs) -> None:  # type: ignore[no-untyped-def]
    sim = SimulatedDriveboard()
    sim.pos = [1226.0, 0.0, 0.0]  # head resting on X2 at power-on
    r = rigs(sim=sim, connect=False)
    r.machine.connect()
    r.wait(lambda: r.agent.snapshot()["recover_available"])
    for _ in range(10):
        r.agent.tick()
        time.sleep(0.01)
    snap = r.agent.snapshot()
    assert snap["activity"] is None and "Press Recover" in snap["message"]
    assert "sitting on the right-hand X limit" in snap["message"]
    assert not [e for e in sim.state.executed if e[0] == "homing"]
    assert r.client.post("/api/recover", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.snapshot()["activity"] is None and not r.machine.status().stops)
    assert r.agent.snapshot()["homed"]


def test_limit_hit_during_job_fails_it_and_offers_one_tap_recovery(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(profile=MachineProfile(bed_width=1240, bed_height=620))
    r.queue(cut_job([[1200, 10], [1235, 10]]))
    r.agent.load("job.json")
    r.agent.start()
    r.wait(lambda: r.agent.state.run_state == "idle")
    for _ in range(10):
        r.agent.tick()
        time.sleep(0.01)
    snap = r.agent.snapshot()
    assert snap["message_is_error"]
    assert snap["message"] == ("Hit the right-hand X limit, so the job was stopped. Press Recover "
                               "to get the head off the switch.")
    assert snap["activity"] is None and snap["recover_available"]  # no automatic move
    assert list((r.folder / "failed").glob("job.*.error.txt"))
    assert r.client.post("/api/recover", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.snapshot()["activity"] is None and not r.machine.status().stops)
    assert r.client.post("/api/recover", headers=HDR).status_code == 409  # nothing pressed now


# ------------------------------------------------------------------ edit + notes (web queue)

def supabase_rig(rigs, fake: FakeSupabase, **kw: Any) -> Rig:  # type: ignore[no-untyped-def]
    return rigs(source=make_source(fake), **kw)


def test_edit_urls_only_for_the_web_queue(rigs) -> None:  # type: ignore[no-untyped-def]
    fake = FakeSupabase()
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000001", note="Edited at the laser")
    r = supabase_rig(rigs, fake, profile=MachineProfile(web_url="https://laser.example/"))
    r.agent.refresh_queue()
    snap = r.agent.snapshot()
    assert snap["can_edit"]
    q = snap["queue"][0]
    assert q["edit_url"] == "https://laser.example/kiosk-edit?job=8a0f4a8e-1111-4c4c-9999-000000000001"
    assert q["note"] == "Edited at the laser"
    r.agent.load(q["id"])
    job = r.agent.snapshot()["job"]
    assert job["edit_url"] == q["edit_url"] and job["note"] == "Edited at the laser"
    folder = rigs()
    folder.queue(cut_job(SQUARE))
    assert folder.agent.snapshot()["queue"][0]["edit_url"] is None
    assert not folder.agent.snapshot()["can_edit"]


def test_editor_session_is_a_separate_sign_in_for_the_kiosk_only(rigs, caplog) -> None:  # type: ignore[no-untyped-def]
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    fake = FakeSupabase()
    r = supabase_rig(rigs, fake)
    r.agent.refresh_queue()  # the agent's own session
    own = set(fake.valid_tokens)
    assert r.client.post("/api/editor-session").status_code == 403  # kiosk header required
    assert r.client.get("/api/editor-session").status_code == 405  # never a plain GET
    res = r.client.post("/api/editor-session", headers=HDR)
    assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
    session = res.json()["session"]
    assert session["access_token"] not in own and session["refresh_token"]
    assert set(session) == {"access_token", "refresh_token", "expires_in"}
    r.agent.refresh_queue()  # the agent keeps working on its own tokens
    text = " | ".join(rec.getMessage() for rec in caplog.records)
    assert "kiosk: editor_session" in text
    assert session["access_token"] not in text and session["refresh_token"] not in text
    folder = rigs()
    res = folder.client.post("/api/editor-session", headers=HDR)
    assert res.status_code == 409 and "can't be edited" in res.json()["error"]


def test_kiosk_page_cannot_be_framed_and_has_the_edit_tab(rigs) -> None:  # type: ignore[no-untyped-def]
    res = rigs().client.get("/")
    assert res.headers["x-frame-options"] == "DENY"
    assert res.headers["content-security-policy"] == "frame-ancestors 'none'"
    page = res.text
    for needle in ('id="tab-edit"', 'id="edit"', "/api/editor-session", '"lasersaur:session"',
                   "e.origin !== editorOrigin()", "e.source !== f.contentWindow"):
        assert needle in page, needle


def test_default_web_url() -> None:
    assert MachineProfile().web_url == "https://greenhill-laser.vercel.app"
    with pytest.raises(ValueError, match="web_url"):
        MachineProfile.from_dict({"web_url": "javascript:alert(1)"})


def test_back_from_editor_loads_the_edited_copy_and_drops_the_replaced_job(rigs) -> None:  # type: ignore[no-untyped-def]
    fake = FakeSupabase()
    fake.add_job("old")
    r = supabase_rig(rigs, fake)
    r.agent.refresh_queue()
    r.agent.load("old")
    # what public.staff_replace_job does while the kiosk is showing the editor
    fake.add_job("new", note="Edited at the laser")
    fake.jobs["old"].update(status="canceled", note=REPLACED_NOTE)
    r.agent.refresh_queue()
    assert r.agent.state.loaded is None
    assert r.agent.snapshot()["message"] == '"Coaster" was replaced by an edited copy'
    # the kiosk page opened at /?load=new posts this
    res = r.client.post("/api/load/new", headers=HDR)
    assert res.status_code == 200 and res.json()["state"]["job"]["id"] == "new"
    assert fake.jobs["new"]["status"] == "loaded"
    assert res.json()["state"]["job"]["note"] == "Edited at the laser"


def test_load_param_for_a_job_that_is_not_queued_is_refused(rigs) -> None:  # type: ignore[no-untyped-def]
    fake = FakeSupabase()
    fake.add_job("done-one", status="done")
    r = supabase_rig(rigs, fake)
    res = r.client.post("/api/load/done-one", headers=HDR)
    assert res.status_code == 409 and r.agent.state.loaded is None


def test_kiosk_page_has_edit_load_trace_and_init_controls(rigs) -> None:  # type: ignore[no-untyped-def]
    page = rigs().client.get("/").text
    for needle in ('params.get("load")', "history.replaceState", "openEditor(j.edit_url)",
                   "/api/trace", "/api/initialize-bed", "/api/recover",
                   "The head will travel to the far ends of the bed (laser off)"):
        assert needle in page, needle


def test_notes_combine_job_note_and_stop_note() -> None:
    fake = FakeSupabase()
    fake.add_job("a", note="Edited at the laser", error="Stopped at the laser at 40%.")
    fake.add_job("b")
    q = {j.id: j for j in make_source(fake).list_queued()}
    assert q["a"].note == "Edited at the laser · Stopped at the laser at 40%."
    assert q["b"].note is None


def test_publish_bed_size_updates_machine_row() -> None:
    fake = FakeSupabase()
    make_source(fake).publish_bed_size(1224.0, 614.0, datetime.fromisoformat("2026-10-26T15:00:00+00:00"))
    assert fake.machine == {"bed_width_mm": 1224.0, "bed_height_mm": 614.0,
                            "bed_calibrated_at": "2026-10-26T15:00:00+00:00"}


def test_folder_source_publish_is_a_noop(tmp_path: Path) -> None:
    LocalFolderJobSource(tmp_path).publish_bed_size(1, 2, datetime.now())
    assert httpx  # (httpx imported for the fake source)


# ------------------------------------------------------------------ initialize bed: smooth creep, diagonal

def count_calls(obj: Any, name: str) -> list[int]:
    """Wrap obj.name to count calls (returns the live counter)."""
    n = [0]
    orig = getattr(obj, name)

    def wrapped(*a: Any, **k: Any) -> Any:
        n[0] += 1
        return orig(*a, **k)

    setattr(obj, name, wrapped)
    return n


def test_initialize_bed_slows_into_the_creep_without_stopping(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(sim=SimulatedDriveboard(travel=(1226, 616)))
    runs = count_calls(r.machine, "run")
    homes = count_calls(r.machine, "home")
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    assert "Bed initialized: 1224 x 614 mm" in r.agent.snapshot()["message"]
    # today's firmware: one run per axis (fast + creep queued together), homing between
    assert runs[0] == 2 and homes[0] == 3


def diagonal_rig(rigs, travel: tuple[float, float]):  # type: ignore[no-untyped-def]
    return rigs(sim=SimulatedDriveboard(travel=travel, direction_aware_limits=True, version=26.0))


def test_initialize_bed_goes_diagonally_with_direction_aware_firmware(rigs) -> None:  # type: ignore[no-untyped-def]
    r = diagonal_rig(rigs, (1226, 616))
    homes = count_calls(r.machine, "home")
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=30)
    snap = r.agent.snapshot()
    assert "Bed initialized: 1224 x 614 mm" in snap["message"], snap["message"]
    cal = snap["bed_calibration"]
    assert cal["measured_x_mm"] == pytest.approx(1226) and cal["measured_y_mm"] == pytest.approx(616)
    assert homes[0] == 2  # first and last only: no homing between X and Y
    moves = lines(r.sim)
    assert all(e[3] == 0 for e in moves)  # laser off throughout
    assert any(e[2] == 6000 and e[1][:2] == pytest.approx((1098, 549)) for e in moves)  # diagonal, fast
    # the simulator logs where each move ended: the diagonal creep (both axes moving) stops
    # where Y2 trips first, then X alone creeps on to X2 with Y held just off the Y2 switch
    creep = [e[1][:2] for e in moves if e[2] == 300]
    assert 1098 < creep[0][0] < 1226 and creep[0][1] == pytest.approx(616)
    assert creep[-1][0] == pytest.approx(1226) and 600 < creep[-1][1] < 616
    assert r.machine.status().pos[:2] == (0.0, 0.0) and not r.machine.status().stops


def test_diagonal_bed_smaller_than_settings_is_reported(rigs) -> None:  # type: ignore[no-untyped-def]
    r = diagonal_rig(rigs, (1226, 500))
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=30)
    snap = r.agent.snapshot()
    assert "Hit the front Y limit at 500 mm, before 549 mm" in snap["message"], snap["message"]
    assert snap["bed_calibration"] is None


def test_diagonal_switch_out_of_reach_is_reported(rigs) -> None:  # type: ignore[no-untyped-def]
    r = diagonal_rig(rigs, (1250, 616))  # X2 further than nominal + 20 mm
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=30)
    msg = r.agent.snapshot()["message"]
    assert "The carriage didn't press the X2 switch within 20 mm" in msg, msg
    assert r.agent.snapshot()["bed_calibration"] is None
    assert max(e[1][0] for e in lines(r.sim)) == pytest.approx(1240)


def test_jobs_left_loaded_or_running_go_back_in_the_queue_at_start(rigs) -> None:  # type: ignore[no-untyped-def]
    fake = FakeSupabase()
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000001", status="loaded")
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000002", status="running", stop_requested=True)
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000003", status="loaded", machine_id="other")
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000004", status="done")
    r = supabase_rig(rigs, fake)
    r.agent.refresh_queue()
    jobs = fake.jobs
    assert jobs["8a0f4a8e-1111-4c4c-9999-000000000001"]["status"] == "queued"
    run = jobs["8a0f4a8e-1111-4c4c-9999-000000000002"]
    assert run["status"] == "queued" and not run["stop_requested"]
    assert run["error"].startswith("The laser PC restarted during this job")
    assert jobs["8a0f4a8e-1111-4c4c-9999-000000000003"]["status"] == "loaded"  # another machine's
    assert jobs["8a0f4a8e-1111-4c4c-9999-000000000004"]["status"] == "done"
    assert [q["id"][-1] for q in r.agent.snapshot()["queue"]] == ["1", "2"]  # original order
    # only once: a job loaded later in this run is left alone
    jobs["8a0f4a8e-1111-4c4c-9999-000000000001"]["status"] = "loaded"
    r.agent.refresh_queue()
    assert jobs["8a0f4a8e-1111-4c4c-9999-000000000001"]["status"] == "loaded"


def test_simulator_never_touches_jobs_left_loaded(rigs) -> None:  # type: ignore[no-untyped-def]
    fake = FakeSupabase()
    fake.add_job("8a0f4a8e-1111-4c4c-9999-000000000001", status="loaded")
    r = supabase_rig(rigs, fake)
    r.agent._recover_pending = False  # what run --simulate passes (recover_abandoned=False)
    r.agent.refresh_queue()
    assert fake.jobs["8a0f4a8e-1111-4c4c-9999-000000000001"]["status"] == "loaded"
