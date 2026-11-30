# User guide

How to use Greenhill Laser day to day. To install it, see [Set up your own](set-up-your-own.md)
and [Laser PC setup](laser-pc-setup.md).

There are two places you use it:

- **The website**, from any computer: design a job, send it to the laser, watch the queue.
- **The kiosk**, the full-screen page on the PC next to the laser: load a job and press START.
  This is the only place a cut can start.

## 1. Sign in

Open the website and type your school email. You get a 6-digit code by email (check Junk if it
doesn't arrive in a minute). Type the code and you're in. There is no password.

## 2. Make a design

![The editor](images/editor.jpg)

**Bring in a design.** Click **Upload** (or drag files onto the bed). Supported: SVG, DXF,
Illustrator `.ai`, PDF, PNG and JPG. Sizes come from the file, so a 50 mm square in Illustrator
or Inkscape is 50 mm on the bed. You can also make things here:

- **Shapes**: rectangle, circle, polygon, star, and a material test grid.
- **Text**: several fonts, including stencil fonts and a single-line font for fast scoring.
  Double-click text to change the words.
- **Material**: draw where your sheet sits on the bed. **Arrange all inside** packs your designs
  onto it.

**Move things around.** Drag to move, drag the handles to resize or rotate. The Arrange panel on
the right has exact position and size, rotate and flip, align to the bed, and **Copy in a grid**
(for example 3 across × 2 down). Right-click for group, ungroup, offset, combine and subtract.
Double-click a shape to edit its points.

Useful keys: arrow keys nudge 1 mm (Shift: 10 mm), Ctrl+Z undo, Ctrl+D duplicate, Del delete,
Ctrl+G group, Ctrl+S save, scroll to zoom, Space+drag to pan.

**Pick a material** at the top left. Speed and power fill in from the presets your teachers set.

**Set the steps.** Each colour in your design is one step, done top to bottom:

| Step | What the laser does |
|---|---|
| **Cut** | Cuts all the way through along the lines. Optional kerf and tabs. |
| **Score** | Marks a light line on the surface. |
| **Raster** | Fills shapes or engraves photos by scanning back and forth. Choose fill, lines or crosshatch, horizontal or vertical, two-way (faster) or one-way (cleanest edges). Photos can be grayscale or dithered. |
| **Ignore** | The laser skips this colour. |

The default order is raster, then score, then cut, so parts don't drop out before they're
engraved. Drag the step tiles to change it. Holes and inner parts are always cut before their
outline.

**Preview** shows the steps numbered in the order they run, the travel moves (dashed), and an
estimated time.

![Preview](images/editor-preview.jpg)

**Save design** keeps it in **My designs** so you can come back to it.

## 3. Send it to the laser

Click **Queue job**. It goes into the queue the kiosk shows. Open the **Queue** page (the list
icon at the top right) to see the laser's status, where your job is in line, and its progress once it's running.

- You can **Cancel** your own job while it's waiting, or **Stop** it while it's running.
- You can **Edit** a waiting job: change steps, order or position, then **Update job**. It keeps
  its place in line.
- If your teachers turned on approval, your job says **Waiting for teacher approval** until a
  teacher approves it.
- **Download** saves the job as a file. If your laser PC watches a shared drive folder, you can
  copy the file there instead of using the queue.

## 4. Cut it at the laser

![The kiosk with a job loaded](images/kiosk-loaded.jpg)

1. Turn on the laser and the chiller. Put your material on the bed.
2. On the kiosk's **Jobs** tab, find your job in the queue and **drag it into the green box**.
   This only loads it; nothing moves yet.
3. Check the steps, speeds, powers and estimated time on the loaded job.
4. Press **Trace boundary** to run the head around your job with the laser off, and check your
   material covers it. (If the kiosk moved your job to fit on the bed, tracing is required.)
5. Close the lid and press **START**.

While it runs:

- **PAUSE** stops sending new moves. The laser finishes what's already in the controller, so it
  takes a moment to stop.
- **STOP** halts straight away and puts the job back in the queue with a note of how far it got.
- **If the lid is opened or the chiller turns off**, the laser turns off and the job pauses with
  a red message. Fix it, then press **Resume** (or Stop). It never resumes by itself.

![Move head tab during a cut](images/kiosk-move-head.jpg)

The **Move head** tab draws the loaded job where it will cut. Jog with the arrows (1, 10 or
50 mm), or click the bed map to send the head there; the laser stays off. **Home** sends the head
to the home corner. The four lights show the limit switches (press one by hand: its light should
come on).

The **Edit** tab opens the loaded job in the website editor, signed in as the laser PC, so you
can fix a speed or move a part right at the machine. Press **Save changes**.

Finished jobs go to the **Archive**. Drag one back into the queue, or straight into the green box,
to cut it again.

**If something goes wrong:** a limit-switch hit shows which switch and a **Recover** button. A
firmware error needs **Home**. If the controller stops answering, **Reset laser** on the Move head
tab restarts it. The agent's log is `agent/logs/agent.log`.

## 5. Teacher tools

Teachers see a **Teacher** link (graduation cap) in the header, next to Design and Queue:

- **Material presets**: edit speeds and powers for each material and step type, add materials,
  hide or reorder them.
- **Users**: change roles (student, teacher, laser PC) and **Add a teacher** by email.
- **Laser**: **Require teacher approval before cutting**. Students' jobs then wait for a teacher
  to **Approve** them on the Queue page (or on the kiosk with the teacher PIN). Approving never
  starts a cut.
- **Job log**: every run with who, when, material, settings, result and duration. Filter by
  person and dates; export to CSV.

On the Queue page teachers can also cancel, stop, edit or reorder anyone's waiting jobs.

At the kiosk, a teacher PIN (set on the laser PC) unlocks kiosk approval and the firmware update
panel. See [firmware.md](firmware.md).
