"""Lid (door) and chiller interlocks during a cut: the firmware turns the beam off but keeps
moving, so the agent pauses, explains, refuses Resume until it's fixed, never resumes on its
own, and never reports an interrupted job as simply done."""

from __future__ import annotations

import logging
import time
from typing import Any

from test_bed_and_limits import HDR, SQUARE, cut_job, rigs  # noqa: F401  (fixture)

# Enough moves that most of the job is still on the PC (not in the controller's 256-byte
# buffer) when the lid opens, so the pause really holds part of it back.
BIG = [[[10 + i, 10], [60 + i, 10], [60 + i, 60], [10 + i, 60], [10 + i, 10]] for i in range(40)]

LID_PAUSED = ("The lid was opened during the cut, so the laser turned off and the job is "
              "paused. Close the lid, then press Resume to carry on, or Stop. A short stretch "
              "may not be cut.")


def start_held(r: Any, *polylines: Any) -> None:
    """Load and start a job with the simulated machine stalled, so it can't finish yet."""
    r.queue(cut_job(*polylines))
    r.agent.load("job.json")
    r.sim.hold = True
    r.agent.start()


def ticks(r: Any, seconds: float = 0.3) -> None:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        r.agent.tick()
        time.sleep(0.01)


def failed_reason(r: Any) -> str:
    files = list((r.folder / "failed").glob("*.error.txt"))
    assert len(files) == 1, files
    return files[0].read_text(encoding="utf-8").strip()


def test_lid_opened_mid_cut_pauses_blocks_resume_and_needs_a_person(rigs, caplog) -> None:  # type: ignore[no-untyped-def]
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    r = rigs()
    start_held(r, *BIG)
    r.sim.door_open = True
    r.wait(lambda: r.agent.state.run_state == "paused")
    assert r.machine.status().paused  # the driver holds back the unsent part of the job
    assert "lid open during job job.json" in caplog.text
    assert "paused automatically" in caplog.text

    # the controller runs out its buffer (beam off) and then really holds
    r.sim.hold = False
    r.wait(lambda: r.machine.status().fw_idle is True)
    held_at = r.machine.tx_pos
    ticks(r)
    assert r.machine.tx_pos == held_at and not r.machine.job_finished()

    snap = r.agent.snapshot()
    assert snap["run_state"] == "paused"
    assert snap["message"] == LID_PAUSED and snap["message_is_error"]
    assert snap["safety"] == {"message": LID_PAUSED, "kind": "error", "active": True}
    assert snap["resume_blockers"] == ["The lid is open. Close it, then press Resume."]
    # the web queue gets the paused state and why (and the machine card the message)
    state, _, msg = r.source.progress["job.json"]
    assert state == "paused" and msg == LID_PAUSED

    res = r.client.post("/api/resume", headers=HDR)
    assert res.status_code == 409 and "The lid is open" in res.json()["error"]
    assert r.agent.state.run_state == "paused" and r.machine.status().paused

    # closing the lid never resumes by itself
    r.sim.door_open = False
    r.wait(lambda: r.agent.snapshot()["safety"]["kind"] == "warning")
    ticks(r)
    snap = r.agent.snapshot()
    assert snap["run_state"] == "paused" and r.machine.tx_pos == held_at
    assert snap["resume_blockers"] == []
    assert "The lid is closed now: press Resume to carry on, or Stop." in snap["message"]
    assert snap["safety"]["active"]

    # a person presses Resume: the rest is cut, the job is done, with a note
    assert r.client.post("/api/resume", headers=HDR).status_code == 200
    assert r.agent.snapshot()["safety"] is None
    r.wait(lambda: r.agent.state.run_state == "idle")
    assert list((r.folder / "done").glob("job.*.json"))
    assert not (r.folder / "failed").exists()
    snap = r.agent.snapshot()
    assert snap["message"] == ('Finished "Coaster", but the lid was opened during the cut, so a '
                               "short stretch may not be cut. Check the piece.")
    assert snap["message_is_warning"]
    assert snap["safety"] == {"message": snap["message"], "kind": "warning", "active": False}
    assert "resumed at the kiosk after lid open" in caplog.text


def test_chiller_off_mid_cut_pauses_and_stop_requeues_with_the_reason(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    start_held(r, *BIG)
    r.sim.chiller_off = True
    r.wait(lambda: r.agent.state.run_state == "paused")
    snap = r.agent.snapshot()
    assert snap["message"].startswith(
        "The chiller turned off during the cut, so the laser turned off and the job is paused. "
        "Turn the chiller back on (ask a teacher if it won't start), then press Resume")
    assert snap["safety"]["active"] and snap["safety"]["kind"] == "error"
    assert snap["resume_blockers"] == ["The chiller is off. Turn it back on, then press Resume."]
    res = r.client.post("/api/resume", headers=HDR)
    assert res.status_code == 409 and "chiller is off" in res.json()["error"]

    assert r.client.post("/api/stop", headers=HDR).status_code == 200
    r.sim.hold = False
    snap = r.agent.snapshot()
    assert snap["run_state"] == "idle" and snap["safety"] is None
    assert "back in the queue" in snap["message"]
    assert r.source.notes["job.json"].startswith("Stopped at the laser after the chiller turned off")


def test_lid_and_chiller_together(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    start_held(r, *BIG)
    r.sim.door_open = r.sim.chiller_off = True
    r.wait(lambda: r.agent.state.run_state == "paused" and len(r.agent.state.interrupted) == 2)
    r.wait(lambda: "chiller" in r.agent.snapshot()["message"])
    msg = r.agent.snapshot()["message"]
    assert msg.startswith("The lid was opened and the chiller turned off during the cut")
    assert len(r.agent.resume_blockers()) == 2
    r.sim.door_open = False
    r.wait(lambda: len(r.agent.resume_blockers()) == 1)
    assert r.client.post("/api/resume", headers=HDR).status_code == 409
    r.agent.stop()


def test_backstop_job_that_ran_out_of_the_buffer_is_failed_not_done(rigs) -> None:  # type: ignore[no-untyped-def]
    """The whole (small) job was already in the controller when the lid opened, so pausing
    can't hold anything back: it finishes with the beam off. It must not be "done"."""
    r = rigs()
    start_held(r, SQUARE)
    r.wait(lambda: not r.machine.tx_buffer)  # everything sent
    r.sim.door_open = True
    r.wait(lambda: r.agent.state.run_state == "paused")
    r.sim.door_open = False  # even if the lid is closed again before it finishes
    r.sim.hold = False
    r.wait(lambda: r.agent.state.run_state == "idle")
    reason = ("The lid was opened during the cut, so part of it may not be cut. "
              "Check the piece.")
    assert not (r.folder / "done").exists() or not list((r.folder / "done").iterdir())
    assert failed_reason(r) == reason
    snap = r.agent.snapshot()
    assert snap["message"] == reason and snap["message_is_error"]
    assert snap["safety"] == {"message": reason, "kind": "error", "active": False}


def test_backstop_when_the_job_ends_before_the_agent_could_pause(rigs) -> None:  # type: ignore[no-untyped-def]
    """The flag and the end of the job arrive together: still failed, not done."""
    r = rigs()
    start_held(r, SQUARE)
    r.wait(lambda: not r.machine.tx_buffer)
    r.sim.chiller_off = True
    r.sim.hold = False
    # let the job finish without the agent looking, then let it see both at once
    deadline = time.monotonic() + 5
    while not r.machine.job_finished() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert r.machine.job_finished() and r.machine.status().chiller_off
    r.agent.tick()
    assert r.agent.state.run_state == "idle"
    assert failed_reason(r).startswith("The chiller turned off during the cut, so part of it")


def test_lid_opened_while_paused_and_holding_is_not_an_interruption(rigs) -> None:  # type: ignore[no-untyped-def]
    """Pause, wait for the head to stop, open the lid to look: nothing was cut with the beam
    off, so the job finishes normally. Resume still waits for the lid to close."""
    r = rigs()
    start_held(r, *BIG)
    r.agent.pause()
    r.sim.hold = False
    r.wait(lambda: r.machine.status().fw_idle is True)
    r.sim.door_open = True
    r.wait(lambda: r.machine.status().door_open)
    ticks(r)
    snap = r.agent.snapshot()
    assert snap["safety"] is None and not r.agent.state.interrupted
    assert r.client.post("/api/resume", headers=HDR).status_code == 409
    r.sim.door_open = False
    r.wait(lambda: not r.agent.resume_blockers())
    assert r.client.post("/api/resume", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.state.run_state == "idle")
    assert r.agent.snapshot()["message"] == 'Finished "Coaster"'
    assert list((r.folder / "done").glob("job.*.json"))


def test_no_interlock_job_is_unchanged(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.agent.start()
    r.wait(lambda: r.agent.state.run_state == "idle")
    snap = r.agent.snapshot()
    assert snap["message"] == 'Finished "Coaster"' and snap["safety"] is None
    assert snap["resume_blockers"] == []


def test_kiosk_page_has_the_safety_banner(rigs) -> None:  # type: ignore[no-untyped-def]
    page = rigs().client.get("/").text
    assert 'id="safety"' in page and 'id="safety-text"' in page and "renderSafety" in page
    assert "resume_blockers" in page
