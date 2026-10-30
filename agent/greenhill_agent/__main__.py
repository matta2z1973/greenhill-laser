"""Command line: `python -m greenhill_agent {run,compile,list-ports}`."""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from pathlib import Path

from . import __version__
from .profile import MachineProfile, load_profile


SIMULATED_FIRMWARE = {"version": 18.07}  # what --simulate's board reports


def simulated_flash_runner(cmd: list[str], on_line) -> int:  # type: ignore[no-untyped-def]
    """--simulate stand-in for avrdude: never touches a port, just "installs" the chosen hex
    so the next simulated board reports its version."""
    from .firmware import FirmwareStore

    target = next((a.split(":w:", 1)[1].rsplit(":", 1)[0].strip('"') for a in cmd if a.startswith("-Uflash:w:")), "")
    by_file = {Path(v.file).name: v for v in FirmwareStore().versions}
    chosen = by_file.get(Path(target).name)
    if chosen is None:
        on_line(f"(simulated) unknown firmware file {target!r}")
        return 1
    for line in ("(simulated) avrdude: AVR device initialized and ready to accept instructions",
                 "(simulated) avrdude: writing flash", "(simulated) avrdude: verifying ...",
                 "(simulated) avrdude done.  Thank you."):
        on_line(line)
        time.sleep(0.4)
    SIMULATED_FIRMWARE["version"] = chosen.number
    return 0


def quiet_http_logs() -> None:
    """httpx logs every request at INFO (2-3 per queue poll), drowning the machine events."""
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)


def build_machine(profile: MachineProfile, simulate: bool):  # -> Machine
    from .driveboard.driver import ConnectError, DriveboardMachine, find_controller

    if profile.driver != "driveboard":
        raise SystemExit(f"unknown driver {profile.driver!r} (only 'driveboard' exists so far)")
    if simulate:
        from .driveboard.simulator import SimulatedDriveboard

        # a new simulated board on every (re)connect reports the last "flashed" version
        def make_sim() -> SimulatedDriveboard:
            v = SIMULATED_FIRMWARE["version"]
            return SimulatedDriveboard(version=v, direction_aware_limits=v >= 26)

        return DriveboardMachine(make_sim, appver=__version__)

    def open_port():  # type: ignore[no-untyped-def]
        from .transport import SerialTransport

        port = profile.serial_port or find_controller(profile.baudrate)
        if not port:
            raise ConnectError("no controller found; set serial_port in profile.local.json")
        return SerialTransport(port, profile.baudrate)

    return DriveboardMachine(open_port, appver=__version__)


def build_source(profile: MachineProfile):  # -> JobSource
    from .jobsource import (CombinedJobSource, JobSourceError, LocalFolderJobSource,
                            SupabaseJobSource, WatchedFolderJobSource)

    js = profile.job_source
    if js.type == "folder":
        folder = profile.job_folder()
        folder.mkdir(parents=True, exist_ok=True)
        return LocalFolderJobSource(folder)
    if js.type == "supabase":
        try:
            web = SupabaseJobSource(js.supabase_url, js.supabase_anon_key,
                                    js.machine_email, js.machine_password, js.machine_id)
        except JobSourceError as e:
            raise SystemExit(str(e)) from e
        watch = profile.watch_folder()
        if watch is None:
            return web
        # never created or checked here: a network drive may be offline at start-up, and the
        # agent must come up anyway (the kiosk says the folder isn't reachable)
        return CombinedJobSource(web, WatchedFolderJobSource(
            watch, scan_seconds=min(js.poll_seconds, 3.0)))
    raise SystemExit(f"unknown job_source.type {profile.job_source.type!r}")


def cmd_run(args: argparse.Namespace) -> int:
    from .agent import Agent
    from .kiosk import serve

    profile = load_profile(args.profile)
    if args.port:
        profile.serial_port = args.port
    machine = build_machine(profile, args.simulate)
    source = build_source(profile)
    from .calibration import CALIBRATION_FILE, CalibrationStore

    # a simulated bed must never overwrite the real machine's measurement
    cal_file = (CALIBRATION_FILE.with_name("calibration.simulated.local.json") if args.simulate
                else CALIBRATION_FILE)
    sim_extra = {}
    if args.simulate:
        # the kiosk's firmware panel works against the simulator without touching a real port
        profile.serial_port = "SIMULATED"
        sim_extra["firmware_runner"] = simulated_flash_runner
    agent = Agent(machine, source, profile, auto_load=args.auto_load,
                  calibration=CalibrationStore(cal_file), publish_bed_size=not args.simulate,
                  recover_abandoned=not args.simulate,
                  **sim_extra)
    agent.tick()  # first connection attempt before the page comes up
    agent.refresh_queue()
    agent.start_background()
    host, port = profile.kiosk.host, profile.kiosk.port
    jobs = str(getattr(source, "folder", profile.job_source.type))
    if profile.watch_folder() is not None:
        jobs += f" + shared drive folder {profile.watch_folder()}"
    print(f"Kiosk: http://{host}:{port}/  (machine: {'SIMULATED' if args.simulate else profile.serial_port or 'auto-detect'};"
          f" jobs: {jobs})")
    try:
        serve(agent, host, port)
    finally:
        agent.shutdown()
    return 0


def cmd_compile(args: argparse.Namespace) -> int:
    from .agent import summarize
    from .compiler import JobValidationError, compile_job
    from .driveboard.encoder import encode

    profile = load_profile(args.profile)
    try:
        job = json.loads(Path(args.job).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"cannot read {args.job}: {e}", file=sys.stderr)
        return 2
    try:
        compiled = compile_job(job, profile)
    except JobValidationError as e:
        print(str(e), file=sys.stderr)
        return 1
    s = summarize(compiled)
    data = encode(compiled.ops)
    print(f'Job "{s["name"]}"  (air assist {"on" if s["air_assist"] else "off"})')
    for p in s["passes"]:
        label = f' "{p["label"]}"' if p["label"] else ""
        extra = f', {p["lines"]} lines' if p["lines"] else ""
        rep = f' x{p["repeat"]}' if p["repeat"] > 1 else ""
        print(f'  {p["index"]}. {p["type"]}{label}: {p["speed"]:g} mm/min @ {p["power"]:g}%{rep}'
              f' ({p["items"]} items{extra})')
    print(f'Laser on:  {s["laser_mm"]:.0f} mm    travel: {s["travel_mm"]:.0f} mm')
    print(f'Est. time: {s["est_time"]} (no acceleration; real runs take longer)')
    lb, mb = s["laser_bounds"], s["motion_bounds"]
    if lb:
        print(f"Laser bounds:  x {lb[0]:.2f}..{lb[2]:.2f}  y {lb[1]:.2f}..{lb[3]:.2f} mm")
    if mb:
        print(f"Motion bounds: x {mb[0]:.2f}..{mb[2]:.2f}  y {mb[1]:.2f}..{mb[3]:.2f} mm "
              f"(bed {profile.bed_width:g} x {profile.bed_height:g})")
    print(f"Machine bytes: {len(data):,}")
    for w in s["warnings"]:
        print(f"WARNING: {w}")
    if args.output and not args.dry_run:
        Path(args.output).write_bytes(data)
        print(f"wrote {args.output}")
    return 0


def cmd_firmware(args: argparse.Namespace) -> int:
    """Manual firmware tools. `flash` runs avrdude directly: close the agent first (only
    one program can use the port), and prefer the kiosk's Update firmware button."""
    from .firmware import FirmwareError, FirmwareStore, subprocess_runner

    try:
        store = FirmwareStore(args.dir) if args.dir else FirmwareStore()
    except FirmwareError as e:
        print(e, file=sys.stderr)
        return 2
    if args.action == "list":
        print(f"Firmware for {store.variant} ({store.mcu}) in {store.folder}:")
        for v in store.describe():
            state = "ok" if v["ok"] else f"NOT USABLE: {v['error']}"
            print(f"  {v['version']}: {v['label']}  [{v['file']}, {state}]")
        try:
            store.verified_tools()
            print("  avrdude: ok")
        except FirmwareError as e:
            print(f"  avrdude: NOT USABLE: {e}")
        return 0
    if not args.version or not args.port:
        print("usage: firmware flash <version> --port COM3", file=sys.stderr)
        return 2
    try:
        cmd = store.command(args.version, args.port)
    except FirmwareError as e:
        print(e, file=sys.stderr)
        return 1
    print(" ".join(cmd))
    if not args.yes and input(f"Flash {args.version} to the board on {args.port}? [y/N] ").lower() != "y":
        return 1
    return subprocess_runner(cmd, print)


def cmd_list_ports(args: argparse.Namespace) -> int:
    from .transport import list_serial_ports

    ports = list_serial_ports()
    if not ports:
        print("No serial ports found.")
    for device, desc, hwid in ports:
        hint = "  <- looks like an Arduino/Driveboard" if "uino" in desc else ""
        print(f"{device:8} {desc}  [{hwid}]{hint}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="greenhill_agent", description="Greenhill Laser machine agent")
    ap.add_argument("--version", action="version", version=__version__)
    ap.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="run the agent and the kiosk page")
    r.add_argument("--profile", type=Path, help="profile JSON (default profiles/lasersaur.json)")
    r.add_argument("--port", help="serial port, overrides the profile (e.g. COM3)")
    r.add_argument("--simulate", action="store_true", help="use the built-in firmware simulator")
    # Off by default: the operator drags the job they want into the kiosk's green box.
    r.add_argument("--auto-load", action="store_true", help="load the oldest queued job automatically")
    r.add_argument("--no-auto-load", action="store_false", dest="auto_load", help=argparse.SUPPRESS)
    r.set_defaults(fn=cmd_run)

    c = sub.add_parser("compile", help="validate and compile a greenhill-job file")
    c.add_argument("job", help="greenhill-job .json file")
    c.add_argument("--dry-run", action="store_true", help="only print the summary")
    c.add_argument("-o", "--output", help="write the Driveboard byte stream to this file")
    c.add_argument("--profile", type=Path)
    c.set_defaults(fn=cmd_compile)

    lp = sub.add_parser("list-ports", help="list serial ports")
    lp.set_defaults(fn=cmd_list_ports)

    fw = sub.add_parser("firmware", help="list or flash the shipped Driveboard firmware")
    fw.add_argument("action", choices=["list", "flash"])
    fw.add_argument("version", nargs="?", help="e.g. 26.00 or 18.07 (flash)")
    fw.add_argument("--port", help="serial port, e.g. COM3 (flash)")
    fw.add_argument("--yes", action="store_true", help="don't ask for confirmation")
    fw.add_argument("--dir", type=Path, help=argparse.SUPPRESS)
    fw.set_defaults(fn=cmd_firmware)

    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    quiet_http_logs()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
