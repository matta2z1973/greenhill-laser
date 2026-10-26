# Driveboard firmware

The Lasersaur's Driveboard runs **DriveboardFirmware** (from nortd/driveboardapp, GPL v3+).
Source: [`firmware/src/`](../firmware/src). This machine is the **`driveboardusb`** variant.
Flashable files: [`agent/firmware/`](../agent/firmware) (shipped in the laser-PC package).

| Version | File | What it is |
|---------|------|------------|
| 18.07 | `driveboardusb-18.07.hex` | The original upstream `firmware.driveboardusb.hex`, byte for byte. Restore with this. |
| 26.00 | `driveboardusb-26.00.hex` | 18.07 source plus direction-aware limit switches, built with avr-gcc 7.3.0. |

`agent/firmware/manifest.json` lists each file's sha256. The agent re-checks every file
(and avrdude) before flashing and refuses a damaged copy.

## What changed in 26.00 and why

In 18.07 the step interrupt (`stepper.c`) stops the machine whenever **any** limit switch is
pressed, whichever way the head is moving. Once the head is on a switch, nothing can move it
off except the homing cycle, which turns limits off. So every limit hit meant
"clear the stop, then home", and the position was lost.

26.00 makes the check direction-aware. **X1 only stops a step toward −X and X2 only a step
toward +X**, and the same for Y (and Z on 3-axis builds). The direction comes from the pending
step's direction bits, read the same way the position tracking reads them. The head can now
move away from a switch it's sitting on, and any motion further into a switch still stops.
Unchanged:

- homing still drives into X1/Y1 and stops on them (that motion goes toward the switch);
- `homing_delimit` still backs off pressed switches with limits disabled;
- the status report still lists every pressed switch (`protocol.c`);
- door/chiller interlocks are untouched.

`VERSION` is 2600, reported as "26.00". When the agent sees ≥ 26.00
(`BACKOFF_MIN_FIRMWARE`), its limit recovery steps the head 1 mm at a time away from the
tripped switch until it releases, and **keeps the position**. With 18.07 it still clears the
stop and homes.

The exact change is in `firmware/src/stepper.c` (the block commented "Direction-aware
(Greenhill, VERSION 2600)") and the `VERSION` line in each `config.*.h`.

## Updating from the kiosk

Needs a teacher PIN: set `"firmware_pin": "<pin>"` (text, at least 4 characters) in
`agent\profile.local.json` on the laser PC, which is git-ignored, and restart the agent. With no
PIN set the panel says "Ask a teacher to set firmware_pin to enable" and won't flash. The
agent checks the PIN; after 5 wrong tries it locks for 5 minutes.

1. Wait until nothing is moving (no job, bed init, trace or homing). A loaded job can stay.
2. **Move head** tab → **Firmware** (under Initialize bed). It shows the version on the board.
3. Pick **26.00: limit back-off**, enter the PIN, press **Update firmware** and confirm.
4. The agent releases the serial port, runs avrdude (its output scrolls in the log),
   reconnects, and checks the board reports the new version. About a minute. **Don't turn
   off or unplug the laser meanwhile.**
5. Success: "Firmware 26.00 is installed and running". Press **Home** before carrying on
   (the board rebooted). Failure: the message says what went wrong and suggests **Restore
   18.07** (pick 18.07 and update again).

Command line on the laser PC (close the agent first; only one program can use the port):

```powershell
cd C:\GreenhillLaser\agent
.venv\Scripts\python -m greenhill_agent firmware list
.venv\Scripts\python -m greenhill_agent firmware flash 26.00 --port COM3
```

## Manual avrdude (fallback)

Same command as the old app. From `C:\GreenhillLaser\agent\firmware`, with the agent and the
old app closed:

```powershell
tools_win\avrdude.exe -c arduino -b 115200 -P COM3 -p atmega328p -C tools_win\avrdude.conf -Uflash:w:driveboardusb-26.00.hex:i
```

It ends with "... bytes of flash verified" and "avrdude done. Thank you." The Arduino
bootloader stays in place, so a failed or interrupted flash can always be redone. The old
app's own flash button also works with these files.

## Restoring 18.07

The kiosk: pick **18.07: original (restore)**. Or by hand: as above with
`driveboardusb-18.07.hex`. This is exactly the file that shipped with driveboardapp. The agent
works with either version; with 18.07 limit recovery homes instead of backing off.

## Rebuilding from source

```powershell
py -3 firmware\build.py driveboardusb -o agent\firmware\driveboardusb-26.00.hex
```

`build.py` uses the old build's flags (`-Wall -Os -DF_CPU=16000000 -mmcu=atmega328p
-ffunction-sections --std=c99`, link `-lm`, `objcopy -j .text -j .data -O ihex`) and the
Arduino IDE's avr-gcc 7.3.0 (`--avr-bin` or `AVR_GCC_BIN` to point elsewhere). After
rebuilding, update the sha256 in `agent/firmware/manifest.json`, or the agent refuses the
file.

**Reproducibility:** gcc 7.3.0 does **not** reproduce the shipped 18.07 hex byte for byte.
The unmodified source builds to 13,248 bytes against 13,330 shipped, with the same interrupt
vectors and a different code layout, because the shipped file came from an older avr-gcc. That's
why the restore file is the original shipped hex and not a rebuild. The 26.00 build is 13,272
bytes (`.text` +24 over the 7.3.0 build of 18.07).

## First real flash: what to watch (supervised)

Do this once with a teacher at the machine, lid closed, bed clear, hand near the E-stop.

1. Flash 26.00 from the kiosk. Check it reports 26.00.
2. **Home.** It should home exactly as before (into the left and back switches, then out
   to the origin). If homing runs past a switch without stopping, hit the E-stop and restore
   18.07. That would mean X1/X2 or Y1/Y2 are wired the other way round from what the firmware
   (and `homing_delimit`) assume.
3. **Jog toward a far switch** on the Move head tab, e.g. with the bed map past the right edge,
   or a slow jog right until the X2 switch clicks. The machine must stop at the switch, and the
   kiosk says "Hit the right-hand X limit".
4. **Watch the back-off:** the head should move a few mm *away* from the switch (left) and
   stay there, without homing; the message says it "moved back off the switch". Repeat
   for the front (Y2) switch.
5. Jog *into* a switch the head is already near: it must stop again (motion further into a
   switch is still blocked).
6. Run Initialize bed, then a small test cut.

If anything looks wrong, restore 18.07; everything else keeps working with it.
