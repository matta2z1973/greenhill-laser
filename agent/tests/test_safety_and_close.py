"""Initialize bed's hand check of each far switch, the limit-switch lights, and closing the kiosk.

Background: on the real machine the X2 switch never reported, and Initialize bed drove the
carriage into the frame. Now no motion goes toward a far switch until someone has pressed
it by hand and the status frames showed it.
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest

from greenhill_agent import ops
from greenhill_agent.agent import AgentError
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.kiosk_browser import KioskBrowser, Proc, kiosk_roots, user_data_dir
from greenhill_agent.profile import AGENT_DIR, MachineProfile

from test_bed_and_limits import HDR, SQUARE, cut_job, lines, rigs  # noqa: F401  (fixture)

SCRIPTS = AGENT_DIR / "scripts" / "windows"


def moves_toward(sim: SimulatedDriveboard, axis: int) -> list[tuple]:
    return [e for e in lines(sim) if e[1][axis] > 0.5]


def wait_prompt(r, step: str, switch: str = "x2") -> dict:  # type: ignore[no-untyped-def]
    found: dict = {}

    def ok() -> bool:
        p = r.agent.snapshot()["bed_init"]["prompt"]
        if p and p["step"] == step and p["switch"] == switch:
            found.update(p)
            return True
        return False

    r.wait(ok)
    return found


# ------------------------------------------------------------------ the hand check

def test_switch_seen_then_released_then_moves(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.initialize_bed()
    p = wait_prompt(r, "press")
    assert p["text"].startswith("Press the right-hand X2 limit switch by hand now")
    time.sleep(0.2)
    assert not moves_toward(r.sim, 0), "no motion toward X2 before the switch is seen"
    r.sim.press("x2")
    wait_prompt(r, "release")
    snap = r.agent.snapshot()
    assert {s["key"]: s["pressed"] for s in snap["limit_switches"]}["x2"]
    time.sleep(0.2)
    assert not moves_toward(r.sim, 0), "still no motion while the switch is held"
    r.sim.release("x2")
    r.wait(lambda: moves_toward(r.sim, 0))  # now it goes
    p = wait_prompt(r, "press", "y2")  # and asks again before Y
    assert p["text"].startswith("Press the front Y2 limit switch by hand now")
    assert not moves_toward(r.sim, 1)
    r.operator()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    assert "Bed initialized: 1224 x 614 mm" in r.agent.snapshot()["message"]


def test_switch_never_seen_aborts_without_moving_toward_it(rigs) -> None:  # type: ignore[no-untyped-def]
    sim = SimulatedDriveboard()
    sim.dead_switches.add("x2")  # unplugged: pressing it by hand shows nothing
    r = rigs(sim=sim, switch_timeout=0.5)
    r.agent.initialize_bed()
    r.operator()  # the operator does press it
    r.wait(lambda: r.agent.snapshot()["activity"] is None)
    snap = r.agent.snapshot()
    assert snap["message"] == ("Bed initialization failed: The X2 switch isn't being detected. "
                               "Check that it's connected and that the carriage presses it. "
                               "Bed not initialized.")
    assert snap["message_is_error"] and snap["bed_init"]["error"] == snap["message"]
    assert snap["bed_init"]["prompt"] is None
    assert not moves_toward(sim, 0) and not sim.crashes
    assert snap["bed_calibration"] is None


def test_without_the_check_a_dead_switch_hits_the_frame() -> None:
    """What the check prevents: the simulator reproduces the real failure."""
    sim = SimulatedDriveboard()
    sim.dead_switches.add("x2")
    m = DriveboardMachine(lambda: sim, reset_on_connect=False, status_interval=0.03)
    m.connect()
    try:
        m.run([ops.SetIntensity(0), ops.SetFeedrate(600), ops.Move(1300, 0)])
        deadline = time.monotonic() + 5
        while not m.job_finished() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert sim.crashes == ["x2"] and not m.status().stops  # no stop, no flag
        assert sim.pos[0] == pytest.approx(1231)  # in the frame, 5 mm past the switch
    finally:
        m.close()


def test_y2_is_checked_before_moving_toward_it(rigs) -> None:  # type: ignore[no-untyped-def]
    sim = SimulatedDriveboard()
    sim.dead_switches.add("y2")
    r = rigs(sim=sim, switch_timeout=0.5)
    r.agent.initialize_bed()
    r.operator()
    r.wait(lambda: r.agent.snapshot()["activity"] is None, timeout=20)
    assert "The Y2 switch isn't being detected" in r.agent.snapshot()["message"]
    assert moves_toward(sim, 0)  # X was measured...
    assert not moves_toward(sim, 1) and not sim.crashes  # ...but nothing went toward Y2


def test_cancel_during_the_prompt(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.initialize_bed()
    wait_prompt(r, "press")
    assert r.client.post("/api/initialize-bed/cancel").status_code == 403  # kiosk header
    assert r.client.post("/api/initialize-bed/cancel", headers=HDR).status_code == 200
    r.wait(lambda: r.agent.snapshot()["activity"] is None)
    snap = r.agent.snapshot()
    assert snap["message"].startswith("Bed initialization canceled. The bed size was not changed.")
    assert snap["bed_init"]["prompt"] is None and not moves_toward(r.sim, 0)
    assert r.client.post("/api/initialize-bed/cancel", headers=HDR).status_code == 409


def test_stuck_switch_aborts(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs(switch_timeout=0.5)
    r.agent.initialize_bed()
    wait_prompt(r, "press")
    r.sim.press("x2")  # and never lets go
    r.wait(lambda: r.agent.snapshot()["activity"] is None)
    assert "The X2 switch still reads as pressed" in r.agent.snapshot()["message"]
    assert not moves_toward(r.sim, 0)


def test_lid_must_be_closed_again_before_moving(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.initialize_bed()
    wait_prompt(r, "press")
    r.sim.door_open = True  # opened the lid to reach the switch
    r.sim.press("x2")
    wait_prompt(r, "release")
    r.sim.release("x2")
    p = wait_prompt(r, "lid")
    assert p["text"] == "Close the lid to carry on."
    time.sleep(0.2)
    assert not moves_toward(r.sim, 0)
    r.sim.door_open = False
    r.wait(lambda: moves_toward(r.sim, 0))
    r.agent.stop()


def test_new_bed_init_defaults() -> None:
    p = MachineProfile()
    assert p.bed_init_fast_fraction == 0.9 and p.bed_init_overrun_mm == 20.0
    assert p.bed_init_creep_fraction == 0.05  # 300 mm/min at the 6000 seekrate


# ------------------------------------------------------------------ switch lights

def test_limit_switch_lights_follow_the_status(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    sw = r.agent.snapshot()["limit_switches"]
    assert [(s["key"], s["label"], s["pressed"]) for s in sw] == [
        ("x1", "left X1", False), ("x2", "right X2", False),
        ("y1", "back Y1", False), ("y2", "front Y2", False)]
    r.sim.press("y1")
    r.wait(lambda: {s["key"]: s["pressed"] for s in r.agent.snapshot()["limit_switches"]}["y1"])
    lit = [s["key"] for s in r.agent.snapshot()["limit_switches"] if s["pressed"]]
    assert lit == ["y1"]
    r.sim.release("y1")
    r.wait(lambda: not any(s["pressed"] for s in r.agent.snapshot()["limit_switches"]))


def test_page_has_lights_hint_close_and_title(rigs) -> None:  # type: ignore[no-untyped-def]
    page = rigs().client.get("/").text
    assert "<title>Lasersaur</title>" in page and "<h1>Lasersaur</h1>" in page
    assert "Greenhill Laser</h1>" not in page
    assert "Press a switch by hand: its light should come on. If it doesn't, the laser can't stop there." in page
    assert "✕ Close" in page and "/api/close-kiosk" in page
    assert ("Close the laser screen? The laser keeps taking jobs in the background. "
            "\" +\n                       \"Reopen it with the Greenhill Laser icon on the Desktop.") in page
    assert "/api/initialize-bed/cancel" in page


# ------------------------------------------------------------------ closing the kiosk

KIOSK_DIR = Path(r"C:\GreenhillLaser\agent\kiosk-browser")


def procs() -> list[Proc]:
    return [
        Proc(10, 1, r'"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" '
                    r'--user-data-dir="C:\GreenhillLaser\agent\kiosk-browser" --kiosk http://127.0.0.1:8765/'),
        Proc(11, 10, r'msedge.exe --type=renderer --user-data-dir="C:\GreenhillLaser\agent\kiosk-browser"'),
        Proc(12, 11, r'msedge.exe --type=gpu-process --user-data-dir=C:\GreenhillLaser\agent\KIOSK-BROWSER\ '),
        Proc(20, 1, r'"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --profile-directory=Default'),
        Proc(21, 20, r'msedge.exe --type=renderer'),
        Proc(30, 1, r'msedge.exe --user-data-dir="C:\GreenhillLaser\agent\kiosk-browser-old"'),
        Proc(40, 1, r'msedge.exe --user-data-dir="C:\Users\teacher\AppData\Local\Microsoft\Edge\User Data"'),
        Proc(50, 1, ""),
    ]


def test_only_the_kiosk_profile_is_targeted() -> None:
    assert user_data_dir('x --user-data-dir="a b\\c" y') == "a b\\c"
    assert user_data_dir("x --user-data-dir=a\\c y") == "a\\c"
    roots = kiosk_roots(procs(), KIOSK_DIR)
    assert [p.pid for p in roots] == [10]  # the kiosk tree's root only; never 20, 30, 40


def make_closer(found: list[Proc]) -> tuple[KioskBrowser, list[int]]:
    killed: list[int] = []
    return KioskBrowser(KIOSK_DIR, lister=lambda: found, killer=killed.append), killed


def test_close_endpoint_kills_only_the_kiosk_tree(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.kiosk_browser, killed = make_closer(procs())
    assert r.client.post("/api/close-kiosk").status_code == 403  # kiosk header required
    res = r.client.post("/api/close-kiosk", headers=HDR)
    assert res.status_code == 200
    deadline = time.monotonic() + 3
    while not killed and time.monotonic() < deadline:
        time.sleep(0.02)
    assert killed == [10]
    assert r.machine.status().connected  # the agent keeps running


def test_close_refused_while_a_job_runs(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.kiosk_browser, killed = make_closer(procs())
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.sim.hold = True
    r.agent.start()
    res = r.client.post("/api/close-kiosk", headers=HDR)
    assert res.status_code == 409 and "Stop or finish the job" in res.json()["error"]
    r.agent._activity = "calibrate"
    with pytest.raises(AgentError):
        r.agent.close_kiosk()
    r.agent._activity = None
    r.agent.stop()
    time.sleep(0.6)
    assert killed == []


def test_close_without_a_kiosk_profile_window_says_alt_f4(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.agent.kiosk_browser, killed = make_closer([p for p in procs() if p.pid not in (10, 11, 12)])
    res = r.client.post("/api/close-kiosk", headers=HDR)
    assert res.status_code == 409 and "Alt+F4" in res.json()["error"]
    assert killed == []


def test_default_closer_uses_the_agent_kiosk_profile() -> None:
    from greenhill_agent.agent import Agent
    from greenhill_agent.jobsource import LocalFolderJobSource

    m = DriveboardMachine(lambda: SimulatedDriveboard(), reset_on_connect=False)
    a = Agent(m, LocalFolderJobSource(Path(".")), MachineProfile(), auto_load=False)
    assert a.kiosk_browser.profile_dir == AGENT_DIR / "kiosk-browser"


# ------------------------------------------------------------------ start-laser.bat

def test_start_laser_bat_reuses_a_running_agent_and_uses_the_kiosk_profile() -> None:
    raw = (SCRIPTS / "start-laser.bat").read_bytes()
    assert b"\r\n" in raw and raw.count(b"\n") == raw.count(b"\r\n")  # CRLF only
    text = raw.decode("ascii")
    check = text.index("http://127.0.0.1:8765/api/state")
    skip = text.index("if not errorlevel 1 goto open")
    start_agent = text.index('start "Greenhill Laser agent" /min cmd /c "%~dp0run-agent.bat"')
    label = text.index("\r\n:open\r\n")
    assert check < skip < start_agent < label  # already running -> straight to :open
    edge = next(line for line in text.splitlines() if line.startswith('start "" msedge'))
    assert '--user-data-dir="%CD%\\kiosk-browser"' in edge
    for flag in ("--kiosk http://127.0.0.1:8765/", "--edge-kiosk-type=fullscreen", "--no-first-run"):
        assert flag in edge
    # %CD% is agent\ (cd /d "%~dp0..\.."), so the closer's folder is the same one
    assert 'cd /d "%~dp0..\\.."' in text
    assert MachineProfile().kiosk.browser_profile_dir == "kiosk-browser"


def test_all_bat_files_are_crlf() -> None:
    for f in SCRIPTS.glob("*.bat"):
        raw = f.read_bytes()
        assert raw.count(b"\n") == raw.count(b"\r\n"), f.name
