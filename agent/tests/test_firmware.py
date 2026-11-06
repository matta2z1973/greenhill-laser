"""Firmware update: shipped files + checksums, teacher PIN with rate limit, idle checks, and
the flash flow with a fake avrdude runner and a simulated board that reboots at a new version.
avrdude is never run and no real port is opened."""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any, Callable

import pytest
from fastapi.testclient import TestClient

from greenhill_agent.agent import PIN_MAX_FAILURES, PIN_WINDOW, Agent, AgentError
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.firmware import FIRMWARE_DIR, FirmwareError, FirmwareStore, sha256
from greenhill_agent.jobsource import LocalFolderJobSource
from greenhill_agent.kiosk import create_app
from greenhill_agent.profile import MachineProfile

from test_bed_and_limits import SQUARE, cut_job

PIN = "4071"  # made up for the tests
HDR = {"X-Greenhill-Kiosk": "1"}


# ------------------------------------------------------------------ shipped files

def test_shipped_manifest_verifies() -> None:
    store = FirmwareStore()
    assert store.variant == "driveboardusb" and store.mcu == "atmega328p"
    assert [(v.version, v.label) for v in store.versions] == [
        ("26.01", "stop fix"), ("26.00", "limit back-off"), ("18.07", "original (restore)")]
    for v in store.versions:
        assert sha256(store.verified_hex(v.version)) == v.sha256
    avrdude, conf = store.verified_tools()
    assert avrdude.name == "avrdude.exe" and conf.name == "avrdude.conf"
    assert all(d["ok"] for d in store.describe())


def test_avrdude_command_matches_the_old_app(tmp_path: Path) -> None:
    store = FirmwareStore()
    cmd = store.command("26.00", "COM3")
    assert cmd[1:] == ["-c", "arduino", "-b", "115200", "-P", "COM3", "-p", "atmega328p",
                       "-C", str(FIRMWARE_DIR / "tools_win" / "avrdude.conf"),
                       f"-Uflash:w:{FIRMWARE_DIR / 'driveboardusb-26.00.hex'}:i"]
    with pytest.raises(FirmwareError, match="serial port"):
        store.command("26.00", "")
    with pytest.raises(FirmwareError, match="no firmware '99.00'"):
        store.command("99.00", "COM3")


def copy_store(tmp_path: Path) -> Path:
    dest = tmp_path / "firmware"
    shutil.copytree(FIRMWARE_DIR, dest)
    return dest


def test_corrupted_hex_is_refused(tmp_path: Path) -> None:
    d = copy_store(tmp_path)
    f = d / "driveboardusb-26.00.hex"
    data = bytearray(f.read_bytes())
    data[100] = ord("0") if data[100] != ord("0") else ord("1")  # one flipped hex digit
    f.write_bytes(bytes(data))
    store = FirmwareStore(d)
    with pytest.raises(FirmwareError, match="corrupted"):
        store.verified_hex("26.00")
    with pytest.raises(FirmwareError, match="corrupted"):
        store.command("26.00", "COM3")
    state = {v["version"]: v for v in store.describe()}
    assert not state["26.00"]["ok"] and state["18.07"]["ok"]


def test_corrupted_or_missing_avrdude_is_refused(tmp_path: Path) -> None:
    d = copy_store(tmp_path)
    (d / "tools_win" / "avrdude.conf").write_text("tampered")
    with pytest.raises(FirmwareError, match="avrdude.conf is corrupted"):
        FirmwareStore(d).command("18.07", "COM3")
    d2 = copy_store(tmp_path / "second")
    (d2 / "tools_win" / "avrdude.exe").unlink()
    with pytest.raises(FirmwareError, match="avrdude.exe is missing"):
        FirmwareStore(d2).verified_tools()


def test_manifest_problems(tmp_path: Path) -> None:
    with pytest.raises(FirmwareError, match="manifest"):
        FirmwareStore(tmp_path)
    d = copy_store(tmp_path)
    m = json.loads((d / "manifest.json").read_text())
    m["versions"][1]["file"] = "..\\..\\evil.hex"
    (d / "manifest.json").write_text(json.dumps(m))
    with pytest.raises(FirmwareError, match="bad file name"):
        FirmwareStore(d).verified_hex("26.00")


# ------------------------------------------------------------------ rig

class Board:
    """Hands the driver whatever 'board' is plugged in, so a flash can swap it."""

    def __init__(self, version: float = 18.07) -> None:
        self.sim = SimulatedDriveboard(version=version)
        self.fail_connect = False

    def __call__(self) -> SimulatedDriveboard:
        if self.fail_connect:
            raise OSError("could not open port 'SIM'")
        return self.sim


def make_agent(tmp_path: Path, *, pin: str | None = PIN, runner: Callable | None = None,
               store: FirmwareStore | None = None, clock: Callable[[], float] = time.monotonic,
               reconnect_timeout: float = 3.0) -> tuple[Agent, Board, DriveboardMachine]:
    board = Board()
    m = DriveboardMachine(board, reset_on_connect=False, status_interval=0.03)
    m.connect()
    agent = Agent(m, LocalFolderJobSource(tmp_path), MachineProfile(firmware_pin=pin),
                  auto_load=False, firmware=store or FirmwareStore(), firmware_runner=runner,
                  firmware_reconnect_timeout=reconnect_timeout, clock=clock)
    wait(lambda: m.status().firmware_version is not None)
    return agent, board, m


def wait(cond: Callable[[], Any], timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if cond():
            return
        time.sleep(0.01)
    raise AssertionError("timed out")


def wait_done(agent: Agent) -> dict[str, Any]:
    wait(lambda: agent.snapshot()["activity"] is None, timeout=15)
    return agent.snapshot()


class FakeAvrdude:
    """Records the command; 'flashes' by plugging in a board that boots the new version."""

    def __init__(self, board: Board | None = None, new_version: float | None = 26.0,
                 rc: int = 0) -> None:
        self.board, self.new_version, self.rc = board, new_version, rc
        self.calls: list[list[str]] = []
        self.port_was_closed: bool | None = None

    def __call__(self, cmd: list[str], on_line: Callable[[str], None]) -> int:
        self.calls.append(cmd)
        assert self.board is not None
        self.port_was_closed = self.board.sim.closed
        for line in ("avrdude: AVR device initialized and ready to accept instructions",
                     "Writing | ################################################## | 100% 2.10s",
                     "avrdude: 13272 bytes of flash verified"):
            on_line(line)
        # the board reboots either way: new firmware if it worked, the old one if not
        version = self.new_version if self.rc == 0 and self.new_version else self.board.sim.version
        self.board.sim = SimulatedDriveboard(version=version)
        return self.rc


# ------------------------------------------------------------------ PIN + idle

def test_no_pin_means_disabled(tmp_path: Path) -> None:
    agent, _, m = make_agent(tmp_path, pin=None)
    try:
        fw = agent.snapshot()["firmware"]
        assert not fw["pin_set"]
        assert "Ask a teacher to set firmware_pin to enable" in fw["blockers"]
        with pytest.raises(AgentError, match="Ask a teacher to set firmware_pin"):
            agent.flash_firmware("26.00", "")
        assert MachineProfile().firmware_pin is None  # default: disabled
    finally:
        m.close()


def test_pin_is_checked_and_rate_limited(tmp_path: Path) -> None:
    now = [1000.0]
    runner = FakeAvrdude()
    agent, board, m = make_agent(tmp_path, runner=runner, clock=lambda: now[0])
    runner.board = board
    try:
        for i in range(PIN_MAX_FAILURES):
            with pytest.raises(AgentError, match="Wrong PIN"):
                agent.flash_firmware("26.00", "0000")
        # locked out now, even with the right PIN
        with pytest.raises(AgentError, match="Too many wrong PINs. Try again in"):
            agent.flash_firmware("26.00", PIN)
        assert not runner.calls
        now[0] += PIN_WINDOW / 2
        with pytest.raises(AgentError, match="Too many wrong PINs"):
            agent._check_pin(PIN)  # still inside the window
        now[0] += PIN_WINDOW / 2 + 1
        agent._check_pin(PIN)  # window over: the right PIN works and clears the count
        assert agent._pin_failures == []
        with pytest.raises(AgentError, match=f"{PIN_MAX_FAILURES - 1} tries left"):
            agent._check_pin("0000")
    finally:
        m.close()


def test_pin_never_appears_in_state(tmp_path: Path) -> None:
    agent, _, m = make_agent(tmp_path)
    try:
        assert PIN not in json.dumps(agent.snapshot(), default=str)
    finally:
        m.close()


def test_refused_unless_idle(tmp_path: Path) -> None:
    runner = FakeAvrdude()
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    try:
        (tmp_path / "job.json").write_text(json.dumps(cut_job(SQUARE)))
        agent.refresh_queue()
        agent.load("job.json")  # a loaded job is fine...
        board.sim.hold = True
        agent.start()  # ...a running one is not
        with pytest.raises(AgentError, match="A job is running"):
            agent.flash_firmware("26.00", PIN)
        agent.stop()
        board.sim.hold = False
        wait(lambda: m.status().ready)
        for activity in ("calibrate", "trace", "home", "recover"):
            agent._activity = activity
            with pytest.raises(AgentError, match="Cannot update the firmware"):
                agent.flash_firmware("26.00", PIN)
        agent._activity = None
        assert not runner.calls
    finally:
        m.close()


# ------------------------------------------------------------------ the flash flow

def test_flash_success_reconnects_at_new_version(tmp_path: Path) -> None:
    runner = FakeAvrdude()
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    old_sim = board.sim
    try:
        (tmp_path / "job.json").write_text(json.dumps(cut_job(SQUARE)))
        agent.refresh_queue()
        agent.load("job.json")
        assert agent.snapshot()["firmware"]["current"] == "18.07"
        agent.flash_firmware("26.00", PIN)
        assert agent.snapshot()["activity"] == "firmware"
        assert "A firmware update is running" in agent.start_blockers()
        snap = wait_done(agent)
        fw = snap["firmware"]
        assert fw["result"] == {"ok": True, "version": "26.00", "reported": "26.0", "exit_code": 0,
                                "suggest_restore": False}
        assert fw["current"] == "26.0"
        assert snap["message"].startswith("Firmware 26.00 is installed and running")
        assert runner.port_was_closed and old_sim.closed  # port released before avrdude
        cmd = runner.calls[0]
        assert cmd[cmd.index("-P") + 1] == "SIM"
        assert cmd[-1].endswith("driveboardusb-26.00.hex:i")
        log = "\n".join(fw["log"])
        assert "Releasing the serial port" in log and "100%" in log and "Board says firmware 26.0" in log
        assert snap["machine"]["connected"] and not snap["homed"]  # rebooted: home again
        assert snap["job"] is not None  # the loaded job survived (recompiled)
        assert m.limit_backoff_supported()  # and the agent hook now sees the new firmware
    finally:
        m.close()


def test_flash_failure_suggests_restore(tmp_path: Path) -> None:
    runner = FakeAvrdude(rc=1)
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    try:
        agent.flash_firmware("26.00", PIN)
        snap = wait_done(agent)
        assert snap["message_is_error"]
        assert "avrdude exit code 1" in snap["message"] and "Restore 18.07" in snap["message"]
        assert snap["firmware"]["result"]["suggest_restore"]
        assert snap["firmware"]["current"] == "18.07"  # old firmware still answering
    finally:
        m.close()


def test_wrong_version_reported_is_a_failure(tmp_path: Path) -> None:
    runner = FakeAvrdude(new_version=None)  # "succeeds" but the board boots the old one
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    try:
        agent.flash_firmware("26.00", PIN)
        snap = wait_done(agent)
        assert snap["message"].startswith("The board reports firmware 18.07, not 26.00.")
        assert not snap["firmware"]["result"]["ok"]
    finally:
        m.close()


def test_board_not_answering_after_flash(tmp_path: Path) -> None:
    def runner(cmd: list[str], on_line: Callable[[str], None]) -> int:
        board.fail_connect = True
        return 0

    agent, board, m = make_agent(tmp_path, runner=runner, reconnect_timeout=0.5)
    try:
        agent.flash_firmware("26.00", PIN)
        snap = wait_done(agent)
        assert "not answering" in snap["message"] and "Restore 18.07" in snap["message"]
        assert not snap["machine"]["connected"]
    finally:
        m.close()


def test_restore_has_no_restore_suggestion(tmp_path: Path) -> None:
    runner = FakeAvrdude(rc=2)
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    try:
        agent.flash_firmware("18.07", PIN)
        snap = wait_done(agent)
        assert "Restore 18.07" not in snap["message"] and not snap["firmware"]["result"]["suggest_restore"]
    finally:
        m.close()


def test_corrupted_file_is_refused_before_touching_the_port(tmp_path: Path) -> None:
    d = copy_store(tmp_path / "fw")
    (d / "driveboardusb-26.00.hex").write_text(":00000001FF\n")
    runner = FakeAvrdude()
    agent, board, m = make_agent(tmp_path, runner=runner, store=FirmwareStore(d))
    runner.board = board
    try:
        with pytest.raises(AgentError, match="corrupted"):
            agent.flash_firmware("26.00", PIN)
        assert not runner.calls and m.status().connected and agent.snapshot()["activity"] is None
    finally:
        m.close()


# ------------------------------------------------------------------ kiosk + CLI

def test_kiosk_endpoint(tmp_path: Path) -> None:
    runner = FakeAvrdude()
    agent, board, m = make_agent(tmp_path, runner=runner)
    runner.board = board
    client = TestClient(create_app(agent), base_url="http://127.0.0.1:8766", client=("127.0.0.1", 5))
    try:
        body = {"version": "26.00", "pin": PIN}
        assert client.post("/api/firmware/flash", json=body).status_code == 403  # no kiosk header
        assert client.post("/api/firmware/flash", headers=HDR, json={"version": "26.00"}).status_code == 400
        r = client.post("/api/firmware/flash", headers=HDR, json={**body, "pin": "9999"})
        assert r.status_code == 409 and "Wrong PIN" in r.json()["error"]
        r = client.post("/api/firmware/flash", headers=HDR, json=body)
        assert r.status_code == 200 and r.json()["state"]["activity"] == "firmware"
        wait_done(agent)
        page = client.get("/").text
        assert "/api/firmware/flash" in page and "Teacher PIN" in page
        assert PIN not in page
    finally:
        m.close()


def test_cli_firmware_list_and_flash_usage(capsys: pytest.CaptureFixture[str]) -> None:
    from greenhill_agent.__main__ import main

    assert main(["firmware", "list"]) == 0
    out = capsys.readouterr().out
    assert "26.00: limit back-off" in out and "18.07: original (restore)" in out and "avrdude: ok" in out
    assert main(["firmware", "flash", "26.00"]) == 2  # no --port: never guesses


def test_profile_pin_must_be_text() -> None:
    with pytest.raises(ValueError, match="firmware_pin"):
        MachineProfile.from_dict({"firmware_pin": 1234})
    assert MachineProfile.from_dict({"firmware_pin": "abcd"}).firmware_pin == "abcd"


def test_simulated_flash_runner_installs_the_chosen_version() -> None:
    """run --simulate: the kiosk's firmware panel 'flashes' the simulator, never a real port."""
    from greenhill_agent import __main__ as cli
    from greenhill_agent.firmware import FirmwareStore

    store = FirmwareStore()
    lines: list[str] = []
    cli.SIMULATED_FIRMWARE["version"] = 18.07
    try:
        assert cli.simulated_flash_runner(store.command("26.00", "SIMULATED"), lines.append) == 0
        assert cli.SIMULATED_FIRMWARE["version"] == 26.0
        assert all(line.startswith("(simulated)") for line in lines)
        board = cli.build_machine(MachineProfile(), simulate=True)
        board.connect()
        try:
            for _ in range(200):
                if board.status().firmware_version:
                    break
                time.sleep(0.02)
            assert float(board.status().firmware_version) == 26.0
            assert board.limit_backoff_supported()
        finally:
            board.close()
        assert cli.simulated_flash_runner(["avrdude", r"-Uflash:w:C:\nope\x.hex:i"], lines.append) == 1
    finally:
        cli.SIMULATED_FIRMWARE["version"] = 18.07
