# Setting up the laser PC

One-time setup of the machine agent on the Windows PC connected to the Lasersaur by USB.
Takes about 20 minutes. The old driveboardapp stays installed as a fallback.

## Before you start

- The setup zip (`greenhill-laser-agent.zip`). It contains the agent and its settings file,
  including the machine account's password, so delete the zip from wherever you copied it
  once setup is done.
- Internet access from the laser PC to `*.supabase.co` (normal HTTPS). If the school
  firewall blocks it, the kiosk will show the web queue as unreachable.

## 1. Install Python 3

1. Download Python 3.12 or newer from <https://www.python.org/downloads/windows/>.
2. Run the installer. Keep **"Use admin privileges when installing py.exe"** and the
   **py launcher** ticked. "Add python.exe to PATH" is optional.
3. Leave Python 2.7 installed; the old app still uses it.

## 2. Copy in the agent

1. Unzip `greenhill-laser-agent.zip` to **`C:\GreenhillLaser`** (so you have
   `C:\GreenhillLaser\agent\README.md`).
2. Double-click **`C:\GreenhillLaser\agent\scripts\windows\install.bat`**. It installs the
   agent and puts a **Greenhill Laser** shortcut on the Desktop and in the Startup folder.
3. At the end it lists serial ports. The Lasersaur is usually an Arduino or FTDI "USB Serial"
   port. The settings file assumes **COM3** (what the old app uses). If the Lasersaur shows
   a different port, open `C:\GreenhillLaser\agent\profile.local.json` in Notepad and change
   `"serial_port"`.

## 3. Stop the old app from grabbing the USB port

Only one program can talk to the Lasersaur at a time.

- Close the old app (`LasersaurApp.bat` window) if it's running.
- If it starts automatically at login, remove it from the Startup folder
  (Win+R → `shell:startup`). Keep its Desktop shortcut as a fallback.

## 4. First start

1. Turn on the Lasersaur and chiller; close the lid.
2. Double-click **Greenhill Laser** on the Desktop. A minimized "Greenhill Laser agent"
   window starts, then the kiosk page (titled **Lasersaur**) opens full screen.
   - If the school's browser policy blocks kiosk mode, the page opens in a normal Edge
     window instead: press F11 for full screen.
   - To close the screen, press **✕ Close** (top right) and confirm, or Alt+F4. The agent keeps
     running and taking jobs; double-click the Desktop icon to open the screen again (it
     won't start a second agent). Close is refused while a job is running.
   - The kiosk uses its own Edge profile (`agent\kiosk-browser`), so it never touches other
     Edge windows. Sign in to the website **inside the kiosk** (the first time you use Edit
     this job); that sign-in stays in the kiosk profile.
3. The kiosk should show the machine as **connected** and **ready**. If not, check the port
   (step 2.3), the USB cable, and `C:\GreenhillLaser\agent\logs\agent.log`.
4. Press **Home**. The head should move to the home corner, as with the old app.
5. On the **Move head** tab, jog a little with the arrow pad to confirm motion, then Home again.
6. **Test every limit switch by hand.** The Move head tab has four lights: left X1, right X2,
   back Y1, front Y2. Press each switch with a finger: its light must come on, and go off when
   you let go. **If a light doesn't come on, the laser can't stop at that switch.** Fix the
   wiring before going further.
7. **Before the first Initialize bed, check the carriage reaches the far switches.** The
   hand-press check in Initialize bed only proves a switch is wired, not that the carriage
   presses it before hitting the frame. With the laser and motors off, push the carriage by
   hand to the right-hand end and to the front: you must hear the X2 and Y2 switches click
   (and see their lights come on, with the agent running) **before** the carriage touches the
   frame. If it touches the frame first, adjust the switch before going on.
8. **Initialize bed** (Move head tab, under STOP). Clear the bed and close the lid, then
   confirm. The head homes. Before it moves toward the right-hand end, a prompt asks you to
   **press the right-hand X2 switch by hand**: press it (open the lid if needed) until the
   prompt says it works, let go, and close the lid. Only then does it run to 90 % of the bed and
   creep slowly (300 mm/min) the last part until the switch clicks, at most 20 mm past the bed edge. It homes, asks the same for the **front Y2**
   switch, measures Y, and homes again. If a switch isn't detected it stops right there with
   a red message and the head never moves toward it; Cancel (or Stop) aborts at any time. The
   kiosk then shows the measured bed size and date (a few mm either side of 1220 × 610 is
   normal). The website's editor uses that size too. Re-run it if the switches or belts are
   adjusted. If it says a switch tripped before 90 % of the bed, check
   `bed_width`/`bed_height`. If it says the carriage didn't press a switch that works by hand,
   check the switch's position.

## 5. First test cut

1. On <https://greenhill-laser.vercel.app>, draw or import a small square (about 20 mm),
   choose **Corrugated cardboard**, set it to **Cut**, and **Queue job**.
2. Within a few seconds it appears as a tile on the kiosk's **Jobs** tab. Drag it into the
   green box to load it.
3. Put cardboard on the bed near the top-left and press **Trace boundary** (under Unload):
   the head moves around the outline of the cut with the laser off, so you can see the
   cardboard covers it. Close the lid and press **Start**.
4. Check the cut lands where the editor showed it and the power looks right. Then queue a
   second job, start it, and press **Stop** on the website: the laser should halt and the job
   go back in the queue.
4. Then test-engrave an image with sharp vertical edges to check the two-direction raster
   lines up (see `raster_bidir_offset_mm` in `agent/README.md` if rows look doubled).

## 6. Teacher PIN and firmware (optional)

- Open `C:\GreenhillLaser\agent\profile.local.json` in Notepad and add a line
  `"firmware_pin": "...",` with a PIN of your choice (in quotes, at least 4 characters). Keep it to
  teachers. Without it the kiosk's firmware panel stays disabled.
- **Only after the first successful test cuts**, a teacher can update the firmware to
  **26.00 (limit back-off)** from the Move head tab, so a limit hit no longer needs a homing
  run. Follow the supervised first-flash checklist in [`docs/firmware.md`](firmware.md);
  **18.07** restores the original at any time.

## 7. Make it hands-off

- **Power settings:** set the PC to never sleep while plugged in (Settings → System →
  Power), or the queue stops being picked up.
- **USB Start button (optional):** keyboard Start is off by default. To use an arcade
  button, program it to send **F13** and add `"kiosk": {"start_keys": ["F13"]}` to
  `profile.local.json`. It only works while the kiosk page is the active window.
- The agent starts at login and restarts itself if it ever exits. Log:
  `C:\GreenhillLaser\agent\logs\agent.log`.

## Updating later

Either unzip a newer `greenhill-laser-agent.zip` over `C:\GreenhillLaser` (keep your
`profile.local.json`), or, if the PC has git and access to the private GitHub repo, clone it
once to `C:\GreenhillLaser` and `git pull` to update. Then run `install.bat` again and restart
the PC (or close the agent window and double-click the shortcut).

## Fallback

If anything goes wrong mid-class, close the kiosk (✕ Close or Alt+F4) and the "Greenhill Laser
agent" window,
and start the old app with its Desktop shortcut. Nothing about the Lasersaur itself changed.
