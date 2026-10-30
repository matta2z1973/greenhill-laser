# Greenhill Laser — web app

Next.js + TypeScript + Tailwind + Fabric.js + Supabase. Students sign in with their school email,
upload a design, place it on a to-scale Lasersaur bed (1220 × 610 mm), assign each colour an
operation, pick a material, and queue a `greenhill-job` v1 (see `../docs/job-format.md`).
**Nothing on the web can start a cut** — jobs start only at the machine.

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # vitest unit tests (no network)
npm run lint
npm run build
```

## Environment

`web/.env.local` (git-ignored; set the same in Vercel):

| Variable | |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Anon (public) key. RLS protects the data. **Never** put a service-role key in this app. |

Without them the login page says the app isn't connected.

## Sign-in

Email one-time **code** (not magic links — Microsoft 365 Safe Links pre-clicks links and burns
them): email → `signInWithOtp({ shouldCreateUser: true })` → 6-digit code →
`verifyOtp({ type: "email" })`. The address must be `@greenhill.org` (checked in the browser for a
friendly message; enforced by a database trigger). The Supabase email templates must show
`{{ .Token }}`. `proxy.ts` (Next 16's middleware) refreshes the session cookie on every request
and sends signed-out visitors to `/login?next=…`.

## Pages

| Path | Who | What |
|---|---|---|
| `/login` | everyone | Email → code sign-in |
| `/` | signed in | Design editor. Save/My designs, Queue job, Download job |
| `/queue` | signed in | Live laser status (offline if no heartbeat for 30 s, door/chiller, loaded job), the queue oldest-first with progress, my recent jobs with failure reasons. Cancel (queued/loaded) / Stop (running/paused) on own jobs; teachers on any job. Teachers also **reorder** waiting jobs (drag the grip, the arrow buttons, or ↑/↓ on the grip; `move_queued_job()` puts the job between its new neighbours) and, when the laser requires approval, **Approve** / **Reject** (canceled with the note "Not approved by …"). Everyone sees "Waiting for teacher approval" on jobs that still need it |
| `/admin` | teachers | Material presets (edit all fields, add, hide, reorder) and users' roles; **Add a teacher** by email (promotes an existing account, or an invite in `role_invites` that applies on first sign-in); **Job log** (every run: when, who, job, material, settings, result, duration; filter by person and dates; CSV); **Laser**: "Require teacher approval before cutting" (`machines.require_approval`). Link hidden for others; RLS enforces it |
| `/kiosk-edit?job=<uuid>` | the laser kiosk only (framed) | The same job editor inside the kiosk's **Edit** tab. Public path (no cookie: a framed site gets none); it signs in with the laser PC's session that the kiosk posts to it (`lib/kioskEmbed.ts` checks the sender is `http://127.0.0.1:8765` or `http://localhost:8765`), kept in memory. **Save changes** = Update job, then tells the kiosk the new id instead of navigating. Only those kiosk origins may frame it (`next.config.ts`); all other pages send `frame-ancestors 'none'` |
| `/edit?job=<uuid>[&from=kiosk]` | job owner, laser PC, teachers | Open a **waiting** job in the full editor and change it (steps, order, design). **Update job** uploads the new job file (+ thumbnail) to the signed-in user's folders and swaps it in, keeping the original's place in line: the owner via `replace_queued_job`, the laser PC (`machine`) or a teacher via `staff_replace_job` (keeps the original owner, design and material; note "Edited at the laser"). The student's saved design is never changed. With `from=kiosk` it returns to the kiosk (`KIOSK_BASE` in `lib/jobEditModel.ts`, `http://127.0.0.1:8765/?load=<new id>`), otherwise to `/queue`. Jobs with a saved design open that design; others are rebuilt from the job file (`lib/job/rebuild.ts`) |

### The laser PC account

The laser PC stays signed in as the `machine` account (`innovation@greenhill.org`) so anyone at the
laser can open and change a waiting job. It signs in with an email code like everyone else, shows
as **Laser PC** in the header, can use the editor, `/queue` (with **Edit** on waiting jobs) and
`/edit`, but not `/admin`. On `/queue`, teachers and the laser PC get **Edit** on any waiting job
(owners on their own); queue rows also show the job's note.

### Raster steps (shown as "Raster"; internally the `engrave` operation)

Students see **Raster** for filling shapes and photos ("Fills the shape or photo by scanning back
and forth"). The internal id stays `engrave` (saved scenes, material settings and the job types
`engrave-fill`/`engrave-image` use it). Each raster step has, saved with the design:

- **Lines**: Horizontal (default) or Vertical → job `direction`; **Travel**: Two-way (default,
  faster) or One-way (cleanest edges) → job `bidirectional`. Both are omitted from the job at
  their defaults (docs/job-format.md § Raster options). Preview draws sample scan lines in that
  direction (arrows show one-way vs alternating), and the time estimate counts one-way returns.
- **Photo** (image steps): Grayscale or Dithered (Floyd–Steinberg), brightness, contrast, invert.
  These are baked into the PNG (`lib/image/photo.ts`, `lib/job/bakeImage.ts`); dithered images are
  baked at exactly the agent's raster grid — `pxsize/2` along a line, `pxsize` between lines,
  swapped for vertical — so the agent's resize is a no-op and the dots survive. The step tile shows
  a live preview made by the same bake (click to enlarge).

### Bed size

When the kiosk has measured the bed ("Initialize bed" → `machines.bed_width_mm/bed_height_mm`),
the editor uses that size for the bed drawing, placing imports and job validation, and the status
bar shows "Bed measured <date>". Otherwise it uses the built-in 1220 × 610 mm (`lib/machine.ts`).

## Data

| Thing | Where |
|---|---|
| Materials | `materials` table (`slug` = editor material id, `settings` = `{cut, score, engrave, image}`); built-ins in `lib/materials.ts` are only a fallback (with a notice) |
| Designs | Row in `designs` (metadata) + scene JSON in Storage `designs/<uid>/<id>.json` + thumbnail `designs/<uid>/<id>.png`. A local auto-draft in localStorage guards against crashes |
| Jobs | Job JSON uploaded to Storage `jobs/<uid>/<id>.json` first, then the `jobs` row inserted (status `queued`). If the student already has an active job with the same name they choose **Replace** (`replace_queued_job()` cancels the old one and the new one takes its place in line) or **keep both** as "Name v2" |
| Approval | `machines.require_approval` (teachers switch it). `jobs.approved_at/approved_by` are stamped by triggers: jobs queued by a teacher or the laser PC are approved, students' are not (whatever the insert says); a student's re-send needs approval again; a teacher's `staff_replace_job` edit is approved, the laser's is not. `set_job_approval()` / `reject_job()` for teachers and the laser PC. Approval only allows a job to be started at the laser; it never starts anything |
| Job log | `job_log`, written only by the `log_job_run` trigger when a run that started ends (done, failed, canceled, or stopped and put back in line). Snapshots of person, job name, material, `jobs.settings` (steps summary from `lib/jobSettings.ts`, sent with the job), times and approver; kept when the job is deleted. Teachers read all rows, others their own; nobody writes |
| Live updates | Realtime on `jobs` and `machines`, with polling fallback |

## Layout

| Path | What |
|---|---|
| `lib/geometry/` | Affine matrices, bounds, curve flattening (0.05 mm), arcs/bulges. Pure. |
| `lib/import/` | SVG (units/DPI incl. Illustrator Save As + Export As, viewBox, transforms, CSS classes, embedded images), DXF, PNG/JPG (DPI), and Illustrator `.ai` / PDF via pdf.js (`pdf.ts` walks the operator list; `pdfjsBrowser.ts` loads the legacy build + Web Worker on demand). Importers return the file's grouping as an `ImportNode` tree. |
| `lib/job/` | `buildJob(scene, operations)`, `validateJob`, `estimateJob`; `bakeImage.ts` is browser-only. |
| `lib/operations.ts` | Colour/image → step rows, default order engrave → score → cut. |
| `lib/supabase/` | Browser client, env, and the proxy's session refresh. |
| `lib/auth.ts`, `lib/materials.ts`, `lib/storage.ts`, `lib/queue.ts`, `lib/admin.ts`, `lib/jobLog.ts` | The **only** modules that talk to Supabase. UI components call these. |
| `lib/sceneTree.ts` | Groups: group/ungroup, editing inside a group, re-fitting group boxes. Pure; keeps every leaf's bed position exact. |
| `lib/jobEditModel.ts`, `lib/jobEdit.ts`, `lib/job/rebuild.ts` | Editing a waiting job: pure rules (who may, which RPC, kiosk URLs), the Supabase calls, and job → scene rebuild. |
| `lib/queueModel.ts` | Pure job/machine logic (row mapping, which buttons show, heartbeat → offline, approval, reorder targets). |
| `lib/jobSettings.ts`, `lib/jobLogModel.ts`, `lib/jobLog.ts` | Steps summary stored with each job; job log rows, filters and CSV (pure); and the log query. |
| `lib/editor/` | Zustand stores (scene + undo history, viewport, preview), selection transforms, thumbnails. |
| `components/` | `editor/` (Fabric canvas in `canvas/`), `queue/`, `admin/`, `auth/`, `app/` (header, nav). |

The scene (format v2) is the single source of truth: each object stores geometry in its own local mm
box plus one matrix (local → parent). Groups hold children whose matrices are relative to the group;
`leaves()` yields every shape/image with its world matrix, which is what the job builder, colour →
step rows and thumbnails use. v1 scenes load unchanged (no groups). Fabric only mirrors the scene
(one Fabric object per object at the level being edited); edits flow back as world matrices.

Imported files keep their structure: the first Ungroup gives the designer's groups (SVG `<g>`, DXF
layers/blocks, PDF form groups), the next gives single shapes. Compound shapes (a letter and its
hole; nested DXF loops of one colour) stay together; open lines become their own objects.
Groups nest (group two groups into an assembly); Ungroup peels one level at a time. Double-click
a group to pick things inside it; Esc or Done leaves.

Picking goes by the drawing, not the bounding box (`lib/hitTest.ts`, `canvas/StageCanvas.ts`): a
shape is hit on its lines (6 px) or inside its fill, so the small square inside a big outline can
be clicked. The selected object still takes clicks anywhere in its box (to drag it), unless
another object's line is under the pointer. Right-click opens a menu (`CanvasMenu.tsx`): group,
ungroup, edit inside, stacking order, duplicate, select all, delete.

Steps follow colours, so **Laser step** in the Arrange panel moves the selected lines to another
step by recolouring them; "New step" picks an unused colour and copies the old step's settings.

Editing: drag/handles, Shift- or Ctrl-click to add/remove from the selection, arrow keys (Shift ×10),
Shift while rotating snaps 15°, Ctrl+Z / Ctrl+Shift+Z, Ctrl+D duplicate, Del delete, Ctrl+A select
all, Ctrl+G group, Ctrl+Shift+G ungroup, Ctrl+] / Ctrl+[ forward / backward (with Shift: to the
front / back), Ctrl+S save, scroll to zoom, Space+drag, Ctrl+drag or middle-drag to pan. Steps: drag a tile by its header (mouse or touch),
or focus it and press Alt+↑/↓; tiles collapse to a one-line summary (remembered for the session).

Making things: **Shapes** (rectangle, circle, polygon, star, material test grid), **Text**
(`lib/text`, bundled OFL fonts in `public/fonts`, plus a single-line Hershey font; double-click text
to edit the words), **Material** draws the material outline (`scene.sheet`, a guide never sent to the
laser) and the right panel's **Arrange all inside** packs designs into it (`lib/arrange/pack.ts`:
shapes inside another shape are grouped with it first; boxes packed MaxRects, turned only when they
won't fit upright). Double-click a shape to edit its points (`lib/editor/nodeEdit.ts`). Right-click:
Offset, Combine / Subtract / Keep overlap / Remove overlap (`lib/geometry/clip.ts`, Clipper2).
Arrange: Copy in a grid. Cut steps: kerf and tabs; raster steps on shapes: line / crosshatch fill;
photo steps: dither patterns. The agent cuts holes and inner parts before their outline
(`insideFirst` on cut passes).

`test/contract.test.ts` builds a job from the fixtures into `../docs/contract/editor-job.json`,
which the agent's tests also compile. After an intended format change: `UPDATE_CONTRACT=1 npm test`.
