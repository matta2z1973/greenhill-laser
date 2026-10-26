"""agent.log must explain what the machine did: one line per event, never one per status frame."""

from __future__ import annotations

import logging
import time

import pytest

from greenhill_agent import ops
from greenhill_agent.__main__ import quiet_http_logs
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard

from test_bed_and_limits import HDR, SQUARE, cut_job, rigs  # noqa: F401  (fixture)


def agent_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name.startswith("greenhill_agent")]


def wait_for(cond, timeout: float = 5.0) -> None:  # type: ignore[no-untyped-def]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if cond():
            return
        time.sleep(0.01)
    raise AssertionError("timed out")


def test_http_client_logs_are_quiet() -> None:
    quiet_http_logs()
    for name in ("httpx", "httpcore"):
        assert logging.getLogger(name).getEffectiveLevel() == logging.WARNING


def test_limit_and_stop_changes_are_logged_once_with_position(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    sim = SimulatedDriveboard()
    m = DriveboardMachine(lambda: sim, reset_on_connect=False, status_interval=0.02)
    m.connect()
    try:
        wait_for(lambda: m.status().firmware_version)
        m.run([ops.SetIntensity(0), ops.SetFeedrate(600), ops.Move(1300, 100)])
        wait_for(lambda: m.job_finished() and m.status().stops)
        time.sleep(0.3)  # ~15 more status frames, all still showing X2
        m.recover_from_limit()
        wait_for(lambda: m.job_finished() and not m.status().stops)
        m.stop()
        wait_for(lambda: "requested" in m.status().stops)
        time.sleep(0.2)
        m.clear_stop()
        wait_for(lambda: not m.status().stops)
        time.sleep(0.2)
    finally:
        m.close()
    lines = agent_lines(caplog)
    pressed = [l for l in lines if l.startswith("limit X2 pressed")]
    assert pressed == ["limit X2 pressed at x=1226.00 y=94.31"]  # once, not per frame
    assert sum(l.startswith("limit X2 released") for l in lines) == 1
    assert sum(l.startswith("firmware stop: Stopped by request at x=0.00 y=0.00") for l in lines) == 1
    assert sum(l == "firmware stop cleared: Stopped by request" for l in lines) == 1
    assert "connected on SIM (controller says hello)" in lines
    assert "firmware 14.08 on SIM" in lines
    assert "closing the serial port SIM" in lines
    assert len(lines) < 25, lines  # events, not a frame dump


def test_idle_machine_logs_nothing(caplog: pytest.LogCaptureFixture) -> None:
    sim = SimulatedDriveboard()
    m = DriveboardMachine(lambda: sim, reset_on_connect=False, status_interval=0.01)
    m.connect()
    try:
        wait_for(lambda: m.status().firmware_version)
        caplog.set_level(logging.INFO, logger="greenhill_agent")
        time.sleep(0.5)  # dozens of status frames
        assert agent_lines(caplog) == []
    finally:
        m.close()


def test_kiosk_actions_bed_init_and_jobs_are_logged(rigs, caplog: pytest.LogCaptureFixture) -> None:  # type: ignore[no-untyped-def]
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    r = rigs()
    r.client.post("/api/move?x=10&y=20", headers=HDR)
    r.client.post("/api/jog?dx=5&dy=0", headers=HDR)
    r.client.post("/api/initialize-bed", headers=HDR)
    r.operator()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    r.queue(cut_job(SQUARE))
    r.client.post("/api/load/job.json", headers=HDR)
    r.client.post("/api/start", headers=HDR)
    r.wait(lambda: r.agent.state.run_state == "idle")
    r.client.post("/api/trace", headers=HDR)  # refused: no job loaded any more
    lines = agent_lines(caplog)
    for want in ("kiosk: move_to(10.0, 20.0)", "kiosk: jog(5.0, 0.0)", "kiosk: initialize_bed",
                 "bed init: homing", "bed init: hand check X2, waiting for: press",
                 "bed init X: fast move to x=1098.0 at 6000 mm/min",
                 "bed init X: creep to x=1240.0 at 300 mm/min, looking for X2",
                 "bed init X: X2 tripped at x=1226.00",
                 "bed init Y: fast move to y=549.0 at 6000 mm/min",
                 "bed init Y: creep to y=630.0 at 300 mm/min, looking for Y2",
                 "bed init done: switches at 1226.00 x 616.00 mm, bed 1224 x 614 mm",
                 "kiosk: load('job.json')", "job loaded: job.json 'Coaster'", "kiosk: start",
                 "job started: job.json 'Coaster'", "job finished: job.json 'Coaster'",
                 "kiosk: trace_boundary"):
        assert want in lines, (want, lines)
    assert any(l.startswith("kiosk: trace_boundary refused: Cannot trace") for l in lines)
    assert any(l.startswith("limit X2 pressed at x=1226.00") for l in lines)


def test_failed_bed_init_and_failed_job_are_logged_as_errors(rigs, caplog: pytest.LogCaptureFixture) -> None:  # type: ignore[no-untyped-def]
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    sim = SimulatedDriveboard()
    sim.dead_switches.add("x2")
    r = rigs(sim=sim, switch_timeout=0.3)
    r.agent.initialize_bed()
    r.wait(lambda: r.agent.snapshot()["activity"] is None)
    errors = [rec.getMessage() for rec in caplog.records if rec.levelno >= logging.ERROR]
    assert any(e.startswith("bed init failed: The X2 switch isn't being detected") for e in errors)


def test_firmware_pin_is_never_logged(rigs, caplog: pytest.LogCaptureFixture) -> None:  # type: ignore[no-untyped-def]
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    r = rigs()
    r.client.post("/api/firmware/flash", headers=HDR, json={"version": "26.00", "pin": "8613"})
    lines = agent_lines(caplog)
    assert "kiosk: flash_firmware('26.00')" in lines
    assert not any("8613" in l for l in lines)
