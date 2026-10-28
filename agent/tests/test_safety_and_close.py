"""Initialize bed defaults, the limit-switch lights, and closing the kiosk."""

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
    assert "by hand" not in page.split("bind(\"initbed\"")[1].split("});")[0]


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


# ------------------------------------------------------------------ controller faults / reset

def test_controller_restart_mid_job_fails_it_with_the_reason(rigs) -> None:  # type: ignore[no-untyped-def]
    from greenhill_agent.driveboard import protocol as p

    r = rigs()
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.sim.hold = True
    r.agent.start()
    r.sim.out.append(p.INFO_HELLO)  # the Arduino rebooted on its own
    r.wait(lambda: r.agent.snapshot()["run_state"] == "idle")
    msg = r.agent.snapshot()["message"]
    assert msg.startswith("Lost connection to the machine: the controller restarted"), msg


def test_reset_laser_restarts_the_board_and_fails_a_running_job(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    r.machine._reset_on_connect = True  # as on the laser PC: opening the port pulses DTR
    r.queue(cut_job(SQUARE))
    r.agent.load("job.json")
    r.sim.hold = True
    r.agent.start()
    res = r.client.post("/api/reset-controller", headers=HDR)
    assert res.status_code == 200
    snap = res.json()["state"]
    assert snap["run_state"] == "idle" and snap["activity"] == "reset"
    assert any((r.folder / "failed").iterdir())  # the interrupted job failed
    again = r.client.post("/api/reset-controller", headers=HDR)
    assert again.status_code == 409 and "restarting" in again.json()["error"]
    r.wait(lambda: r.agent._activity is None, timeout=15)
    assert r.machine.status().connected
    assert not r.sim.hold  # the simulated board really restarted
    snap = r.agent.snapshot()
    assert "restarted" in snap["message"] and not snap["homed"]


def test_reset_needs_the_kiosk_header(rigs) -> None:  # type: ignore[no-untyped-def]
    r = rigs()
    assert r.client.post("/api/reset-controller").status_code == 403
    assert r.agent._activity is None


def test_page_has_a_reset_laser_button(rigs) -> None:  # type: ignore[no-untyped-def]
    page = rigs().client.get("/").text
    assert 'id="resetlaser"' in page and "/api/reset-controller" in page
