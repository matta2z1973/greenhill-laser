# Driveboard firmware

The firmware that runs on the Lasersaur's Driveboard (an ATmega328P, Arduino Uno
compatible). `src/` is the **DriveboardFirmware** from
[nortd/driveboardapp](https://github.com/nortd/driveboardapp) (`firmware/src/`), copied
unchanged except for the one change below. It is free software under the **GNU General
Public License v3 or later** (see the headers in each file); copyright Simen Svale Skogsrud,
Sungeun K. Jeon, Stefan Hechenberger and Nortd Labs. Our changes are under the same license.

`src/flash.py` is the upstream Python 2 build-and-flash script, kept for reference only.
Build with `build.py` instead.

## Greenhill change (VERSION 2600, reported as "26.00")

Direction-aware limit switches, in `stepper.c`'s step interrupt. Upstream stops on *any*
pressed limit, whatever the direction of motion, so once the head is on a switch nothing but
the homing cycle (which disables the limits) can move it off. Now X1 only stops a step toward
−X and X2 only a step toward +X (Y and Z the same way), so the agent can step the head off a
switch and keep its position. Everything else is unchanged: homing still stops on the switch
it drives into, `homing_delimit` still backs off pressed switches with limits disabled, and
the status report still lists every pressed switch. `VERSION` was 2600 in every
`config.*.h` (2601 now, below), so the agent's `BACKOFF_MIN_FIRMWARE = 26.0` check enables the back-off.

See [`docs/firmware.md`](../docs/firmware.md) for flashing, restoring and what to check.

## Greenhill change (VERSION 2601, reported as "26.01")

Two fixes for **Stop during a job** (`planner.c`, `serial.c`), on top of 26.00:

- **Lock-up after Stop.** During a cut the planner's block buffer is full, so the protocol
  loop waits in `planner_line` / `planner_command` for a free slot. A stop empties the
  buffer (head = tail = 0). If the head was on the last slot, the slot being waited for was
  0, so the wait never ended, even after a resume: the controller kept answering status
  but ran nothing (Home, jobs) until it was reset or unplugged. About 1 stop in 14 hit it.
  Now the wait gives up when a stop is requested and the block is dropped.
- **Lost command after stopping an engrave.** Stopping a raster line left the protocol loop
  waiting for raster data that never came; the first byte after the resume (often Home)
  was eaten as raster data. Now the wait ends when the stop clears raster mode.

## Building

```powershell
py -3 firmware\build.py driveboardusb                  # -> firmware\build\firmware.driveboardusb.hex
py -3 firmware\build.py driveboardusb -o out.hex --avr-bin "C:\path\to\avr-gcc\bin"
```

Same flags and steps as the old `backend/build.py`. avr-gcc defaults to the Arduino IDE's
`7.3.0-atmel3.6.1-arduino7` toolchain under `%LOCALAPPDATA%\Arduino15` (or set
`AVR_GCC_BIN`). The laser PC needs no compiler: the built hex is shipped in
`agent/firmware/`.

**Reproducibility:** building the *unmodified* upstream source with avr-gcc 7.3.0 does
**not** reproduce the shipped `firmware.driveboardusb.hex` byte for byte. Ours is 13,248
bytes (`.text` 13,246 + `.data` 2) against 13,330 for the shipped file. Both use the same
interrupt vectors (9, 11, 16, 18, 19), and the shipped image has a jump table in program memory
right after the vector table, which gcc 7.3 lays out differently. So the shipped file was
built with an older avr-gcc. The two 7.3.0 toolchains installed here (`arduino5`, `arduino7`)
give identical output to each other. With the change, `.text` is 13,270 bytes (+24).
