"""Build the Driveboard firmware for one variant (Python 3).

    py -3 firmware/build.py driveboardusb [--avr-bin DIR] [-o OUT.hex] [--keep]

Same steps and flags as the old driveboardapp `backend/build.py` (`build_firmware`):
copy config.<variant>.h to config.h, compile main serial protocol planner sense_control
stepper with `avr-gcc -Wall -Os -DF_CPU=16000000 -mmcu=atmega328p -I. -ffunction-sections
--std=c99`, link with -lm, then `avr-objcopy -j .text -j .data -O ihex`. The build runs in
a temporary copy of src/, so the source tree (and its placeholder config.h) is never
touched. Prints avr-size so flash/RAM use can be compared between builds.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE / "src"
DEFAULT_AVR_BIN = Path(os.environ.get(
    "AVR_GCC_BIN",
    Path.home() / "AppData/Local/Arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/bin"))

DEVICE = "atmega328p"
CLOCK = "16000000"
OBJECTS = ["main", "serial", "protocol", "planner", "sense_control", "stepper"]
CFLAGS = ["-Wall", "-Os", f"-DF_CPU={CLOCK}", f"-mmcu={DEVICE}", "-I.", "-ffunction-sections",
          "--std=c99"]


def tool(avr_bin: Path, name: str) -> str:
    exe = avr_bin / (name + (".exe" if sys.platform == "win32" else ""))
    if not exe.exists():
        raise SystemExit(f"{exe} not found; pass --avr-bin or set AVR_GCC_BIN")
    return str(exe)


def run(cmd: list[str], cwd: Path) -> None:
    print("$", " ".join(cmd))
    subprocess.run(cmd, cwd=cwd, check=True)


def build(variant: str, avr_bin: Path, out: Path, keep: bool = False) -> Path:
    cfg = SRC / f"config.{variant}.h"
    if not cfg.exists():
        variants = sorted(p.name[7:-2] for p in SRC.glob("config.*.h"))
        raise SystemExit(f"unknown variant {variant!r}; have: {', '.join(variants)}")
    gcc, objcopy, size = (tool(avr_bin, n) for n in ("avr-gcc", "avr-objcopy", "avr-size"))
    work = Path(tempfile.mkdtemp(prefix=f"fw-{variant}-"))
    try:
        for f in SRC.iterdir():
            if f.is_file():
                shutil.copy2(f, work / f.name)
        shutil.copy2(cfg, work / "config.h")
        for obj in OBJECTS:
            run([gcc, *CFLAGS, "-c", f"{obj}.c", "-o", f"{obj}.o"], work)
        run([gcc, *CFLAGS, "-o", "main.elf", *[f"{o}.o" for o in OBJECTS], "-lm"], work)
        run([objcopy, "-j", ".text", "-j", ".data", "-O", "ihex", "main.elf", "firmware.hex"], work)
        run([size, "-A", "main.elf"], work)
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(work / "firmware.hex", out)
        if keep:
            shutil.copy2(work / "main.elf", out.with_suffix(".elf"))
        print(f"wrote {out}")
        return out
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("variant", help="config.<variant>.h, e.g. driveboardusb")
    ap.add_argument("--avr-bin", type=Path, default=DEFAULT_AVR_BIN, help="folder with avr-gcc")
    ap.add_argument("-o", "--out", type=Path, help="output .hex (default build/firmware.<variant>.hex)")
    ap.add_argument("--keep", action="store_true", help="also keep the .elf next to the .hex")
    a = ap.parse_args()
    build(a.variant, a.avr_bin, a.out or HERE / "build" / f"firmware.{a.variant}.hex", a.keep)


if __name__ == "__main__":
    main()
