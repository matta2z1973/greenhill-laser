# Setting up the laser PC

One-time setup of the machine agent on the Windows PC connected to the Lasersaur by USB.
Takes about 20 minutes. The old driveboardapp stays installed as a fallback.

Written for Greenhill's laser PC. Setting up your own Lasersaur? Do
[Set up your own](set-up-your-own.md) first; it says what to do instead of the setup zip, and
where this guide says greenhill-laser.vercel.app, use your own website.

## Before you start

- The setup zip (`greenhill-laser-agent.zip`). It contains the agent and its settings file,
  including the machine account's password, so delete the zip from wherever you copied it
  once setup is done.
- Internet access from the laser PC to `*.supabase.co` (normal HTTPS). If the school
  firewall blocks it, the kiosk will show the web queue as unreachable.

## 1. Install Python 3

1. Download Python 3.12 or newer from <https://www.python.org/downloads/windows/>.
2. Run the installer and choose **Customize installation** (not "Install Now", which installs
   Python for your account only, so student accounts can't start the laser). Keep
   **py launcher** and **"for all users"** ticked, Next, then tick **"Install Python for all
   users"** (it goes to `C:\Program Files\Python3xx`). "Add python.exe to PATH" is optional.
3. Leave Python 2.7 installed; the old app still uses it.

## 2. Copy in the agent

1. Unzip `greenhill-laser-agent.zip` to **`C:\GreenhillLaser`** (so you have
   `C:\GreenhillLaser\agent\README.md`).
2. Right-click **`C:\GreenhillLaser\agent\scripts\windows\install.bat`** and choose **Run as
   administrator**. It installs the agent and puts a **Greenhill Laser** shortcut on every
   account's Desktop and in the shared Startup folder, and lets every account write the
   `logs` and `kiosk-browser` folders. Students then use the laser from their own,
   non-admin accounts. (Double-clicked without admin, it sets things up for your account
   only.) If it warns that Python is installed only for this account, redo step 1 and run
   it again; it rebuilds what it needs.
3. At the end it lists serial ports. The Lasersaur is usually an Arduino or FTDI "USB Serial"
   port. The settings file assumes **COM3** (what the old app uses). If the Lasersaur shows
   a different port, open `C:\GreenhillLaser\agent\profile.local.json` in Notepad and change
   `"serial_port"`.

## 3. Stop the old app from grabbing the USB port

Only one program can talk to the Lasersaur at a time.

- Close the old app (`LasersaurApp.bat` window) if it's running.
- If it starts automatically at login, remove it from the Startup folder
  (Win+R → `shell:startup`, and for all accounts `shell:common startup`). Keep its Desktop shortcut as a fallback.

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
     Edge windows. The **Edit** tab opens the website editor on the loaded job, already signed
     in as the laser PC: change steps, speed, power or position, then **Save changes**.
3. The kiosk should show the machine as **connected** and **ready**. If not, check the port
   (step 2.3), the USB cable, and `C:\GreenhillLaser\agent\logs\agent.log`.
4. Press **Home**. The head should move to the home corner, as with the old app.
5. On the **Move head** tab, jog a little with the arrow pad to confirm motion, then Home again.
6. **Test every limit switch by hand.** The Move head tab has four lights: left X1, right X2,
   back Y1, front Y2. Press each switch with a finger: its light must come on, and go off when
   you let go. **If a light doesn't come on, the laser can't stop at that switch.** Fix the
   wiring before going further.
7. **Before the first Initialize bed, check the carriage reaches the far switches.** With the
   laser and motors off, push the carriage by hand to the right-hand end and to the front: you
   must hear the X2 and Y2 switches click (and see their lights come on, with the agent
   running) **before** the carriage touches the frame. If it touches the frame first, adjust
   the switch before going on.
8. **Initialize bed** (Move head tab, under STOP). Clear the bed and confirm; the lid can be
   open (the laser stays off). The head homes, runs at full speed to 90 % of the bed and slows
   (without stopping) to a creep (300 mm/min) until the far switch clicks, at most 20 mm past
   the bed edge. With firmware **26.00** it does X and Y together, diagonally toward the
   front-right corner: when one switch clicks it steps off it and creeps the other axis to its
   switch, then homes once. With **18.07** it does X, homes, does Y, and homes again. Stop
   aborts at any time. The kiosk then shows the measured bed size and date (a few
   mm either side of 1220 × 610 is normal). The website's editor uses that size too. Re-run it
   if the switches or belts are adjusted. If it says a switch tripped before 90 % of the bed,
   check `bed_width`/`bed_height`. If it says the carriage didn't press a switch, check the
   switch's position and wiring.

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

## If the laser stops mid-cut or stops answering

The agent now notices when the controller board restarts by itself, goes silent for 5 s, or the
USB writes keep timing out: the job fails with the reason (for example "Lost connection to the
machine: the controller restarted by itself"), and the agent reconnects on its own. Lost
"buffer free" signals on a noisy USB line no longer stall a cut; the log says "acknowledgements
were lost (electrical noise?)" when that happens.

If it doesn't recover, press **Reset laser** on the Move head tab. It restarts the Driveboard's
Arduino over USB (the same reset it gets every time the port opens), stopping any cut, then
reconnects. Press Home afterwards. The log (`logs\agent.log`) shows which fault happened; a
"Serial transmission error", a controller that restarts, or one that goes silent all point at
the hardware: the USB cable (try a short, shielded one with a ferrite, away from the stepper and
laser power wiring), the Driveboard's 5 V supply, and grounding.

## Updating later

Either unzip a newer `greenhill-laser-agent.zip` over `C:\GreenhillLaser` (keep your
`profile.local.json`), or, if the PC has git, clone the GitHub repo
once to `C:\GreenhillLaser` and `git pull` to update. Then run `install.bat` again and restart
the PC (or close the agent window and double-click the shortcut).

## Fallback

If anything goes wrong mid-class, close the kiosk (✕ Close or Alt+F4) and the "Greenhill Laser
agent" window,
and start the old app with its Desktop shortcut. Nothing about the Lasersaur itself changed.
