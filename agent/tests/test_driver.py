"""Serial driver against the firmware simulator. Never opens a real port."""

from __future__ import annotations

import pytest

from greenhill_agent import ops
from greenhill_agent.driveboard import protocol as p
from greenhill_agent.driveboard.driver import FIRMBUF_SIZE, ConnectError, DriveboardMachine
from greenhill_agent.driveboard.encoder import encode
from greenhill_agent.driveboard.simulator import SimulatedDriveboard


class Clock:
    def __init__(self) -> None:
        self.t = 0.0

    def __call__(self) -> float:
        return self.t

    def sleep(self, dt: float) -> None:
        self.t += dt


def make(sim: SimulatedDriveboard | None = None) -> tuple[DriveboardMachine, SimulatedDriveboard, Clock]:
    sim = sim or SimulatedDriveboard()
    clock = Clock()
    m = DriveboardMachine(lambda: sim, clock=clock, sleep=clock.sleep)
    m.connect(start_thread=False)
    return m, sim, clock


def run(m: DriveboardMachine, clock: Clock, n: int = 50, dt: float = 0.1) -> None:
    # Status requests go out every 0.5 s and a super-status frame (~75 bytes) takes
    # a few polls to read at 32 bytes per poll, so allow several polls per check.
    for _ in range(n):
        clock.t += dt
        m.poll()


def square() -> list[ops.Op]:
    return [ops.SetFeedrate(6000), ops.SetIntensity(0), ops.Move(10, 10),
            ops.SetFeedrate(600), ops.SetIntensity(80), ops.Move(20, 10), ops.Move(20, 20),
            ops.Move(10, 20), ops.Move(10, 10), ops.SetIntensity(0), ops.Move(0, 0, 0)]


def test_connect_waits_for_hello_and_reports_ready() -> None:
    m, sim, clock = make()
    run(m, clock, 5)
    st = m.status()
    assert st.connected and st.ready and not st.stops
    assert st.firmware_version == "14.08"
    assert m.job_finished()


def test_connect_without_hello_fails() -> None:
    sim = SimulatedDriveboard()
    sim.out.clear()
    clock = Clock()
    m = DriveboardMachine(lambda: sim, clock=clock, sleep=clock.sleep, reset_on_connect=False)
    with pytest.raises(ConnectError, match="hello"):
        m.connect(start_thread=False)
    assert sim.closed


def test_connect_open_failure() -> None:
    def boom():  # type: ignore[no-untyped-def]
        raise OSError("could not open port 'COM9'")

    with pytest.raises(ConnectError, match="COM9"):
        DriveboardMachine(boom).connect(start_thread=False)


def test_every_byte_is_sent_twice_and_job_runs() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.raw_written.clear()
    job = square()
    m.run(job)
    assert not m.job_finished()
    run(m, clock, 30)
    assert m.job_finished()
    lines = [e for e in sim.state.executed if e[0] == "line"]
    assert lines[-1][1] == (0.0, 0.0, 0.0)
    assert (20.0, 20.0, 0.0) in [e[1] for e in lines]
    assert [e[3] for e in lines if e[1] == (20.0, 10.0, 0.0)] == [204.0]  # 80% -> 204
    # doubled on the wire; strip control chars (status requests) and compare
    raw = bytes(sim.raw_written)
    assert raw[0::2] == raw[1::2]
    payload = bytes(b for b in raw[0::2] if b not in (p.CMD_STATUS, p.CMD_SUPERSTATUS))
    assert payload == encode(job)
    assert sim.stop_code is None


def test_flow_control_never_overflows_firmware_buffer() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.hold = True  # machine busy: consumes nothing
    big = [ops.Move(x * 0.5, 1.0) for x in range(400)]  # ~4000 bytes
    m.run(big)
    run(m, clock, 200, dt=0.01)
    assert sim.stop_code is None, "rx buffer overflow"
    assert len(sim.rx) <= FIRMBUF_SIZE - 1
    assert len(sim.rx) > FIRMBUF_SIZE - 32  # but it did fill up
    sim.hold = False
    run(m, clock, 400, dt=0.01)
    assert sim.stop_code is None
    assert m.job_finished()
    assert sum(1 for e in sim.state.executed if e[0] == "line") == 400


def test_pause_holds_back_unsent_bytes() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.hold = True
    m.run([ops.Move(x * 0.5, 1.0) for x in range(400)])
    run(m, clock, 5, dt=0.01)
    m.pause()
    sent = m.tx_pos
    sim.hold = False
    run(m, clock, 50, dt=0.01)
    assert m.tx_pos == sent and m.status().paused
    m.unpause()
    run(m, clock, 400, dt=0.01)
    assert m.job_finished()


def test_stop_discards_queue_and_resume_recovers() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.hold = True
    m.run([ops.Move(x * 0.5, 1.0) for x in range(400)])
    run(m, clock, 5, dt=0.01)
    m.stop()
    run(m, clock, 30, dt=0.05)
    assert sim.stop_code == p.ERROR_SERIAL_STOP_REQUEST
    assert m.tx_buffer == bytearray() and m.job_finished()
    st = m.status()
    assert st.stops == frozenset({"requested"}) and st.only_user_stop
    assert st.start_blockers() == []  # a user stop doesn't block the next start
    m.clear_stop()
    sim.hold = False
    run(m, clock, 30, dt=0.05)
    assert sim.stop_code is None and m.firmbuf_used >= 0
    st = m.status()
    assert not st.stops and st.ready


def test_firmware_error_flag_clears_host_buffer() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.hold = True
    m.run([ops.Move(x * 0.5, 1.0) for x in range(400)])
    run(m, clock, 3, dt=0.01)
    sim._request_stop(p.ERROR_LIMIT_HIT_X1)
    run(m, clock, 30, dt=0.05)
    st = m.status()
    assert "x1" in st.stops and st.limit_hit
    assert m.tx_buffer == bytearray()
    assert any("Limit" in w for w in st.start_blockers())


def test_door_open_blocks_start() -> None:
    m, sim, clock = make()
    sim.door_open = True
    run(m, clock, 5)
    st = m.status()
    assert st.door_open and "Door is open" in st.start_blockers()


def test_homing_resumes_and_homes() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    m.home()
    run(m, clock, 5)
    assert ("homing",) in sim.state.executed


def test_disconnect_on_os_error() -> None:
    m, sim, clock = make()
    run(m, clock, 3)

    def broken(size: int) -> bytes:
        raise OSError("device gone")

    sim.read = broken  # type: ignore[method-assign]
    m.poll()
    st = m.status()
    assert not st.connected and not st.ready
    assert st.start_blockers() == ["Machine not connected"]


def test_transmission_error_detected_by_simulator() -> None:
    sim = SimulatedDriveboard()
    sim.write(b"AB")  # not a doubled pair
    assert sim.stop_code == p.ERROR_TRANSMISSION_ERROR


def test_threaded_loop_runs_a_job() -> None:
    import time

    sim = SimulatedDriveboard()
    m = DriveboardMachine(lambda: sim, reset_on_connect=False)
    m.connect()
    try:
        m.run(square())
        deadline = time.monotonic() + 5
        while not m.job_finished() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert m.job_finished()
    finally:
        m.close()
    assert not m.status().connected


# ---- hardware faults: each ends the connection with a reason instead of hanging ----------


def test_silent_controller_disconnects() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    sim.read = lambda size: b""  # type: ignore[method-assign]  # frozen MCU, USB still up
    run(m, clock, 70, dt=0.1)
    assert not m.status().connected
    assert m.last_disconnect is not None and "no reply" in m.last_disconnect


def test_controller_restart_is_detected() -> None:
    m, sim, clock = make()
    run(m, clock, 3)
    m.run(square())
    sim.out.append(p.INFO_HELLO)  # the Arduino rebooted under us (brown-out, noise)
    run(m, clock, 2)
    assert not m.status().connected
    assert m.last_disconnect is not None and "restarted" in m.last_disconnect


def test_lost_acknowledgements_are_resynced() -> None:
    """Every "chunk processed" byte lost on a noisy line used to shrink the send window for
    good, until sending stopped mid-job with the controller idle."""
    m, sim, clock = make()
    run(m, clock, 3)
    read = sim.read
    sim.read = lambda size: bytes(b for b in read(size) if b != p.CMD_CHUNK_PROCESSED)  # type: ignore[method-assign]
    big = [ops.Move(x * 0.5, 1.0) for x in range(400)]  # ~4000 bytes, far more than the window
    m.run(big)
    run(m, clock, 4000, dt=0.01)
    assert sim.stop_code is None, "resync must never overflow the firmware buffer"
    assert m.job_finished() and m.status().connected
    assert sum(1 for e in sim.state.executed if e[0] == "line") == 400


def test_repeated_write_timeouts_disconnect() -> None:
    from greenhill_agent.transport import TransportTimeout

    m, sim, clock = make()
    run(m, clock, 3)

    def stuck(data: bytes) -> int:
        raise TransportTimeout("write timeout")

    sim.write = stuck  # type: ignore[method-assign]
    m.run(square())
    run(m, clock, 10)
    assert not m.status().connected
    assert m.last_disconnect is not None and "timing out" in m.last_disconnect


def test_unexpected_error_in_the_loop_disconnects() -> None:
    m, sim, clock = make()
    run(m, clock, 3)

    def bug(size: int) -> bytes:
        raise RuntimeError("boom")

    sim.read = bug  # type: ignore[method-assign]
    m.poll()
    assert not m.status().connected
    assert m.last_disconnect is not None and "boom" in m.last_disconnect
