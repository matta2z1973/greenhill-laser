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
| `/queue` | signed in | Live laser status (offline if no heartbeat for 30 s, door/chiller, loaded job), the queue oldest-first with progress, my recent jobs with failure reasons. Cancel (queued/loaded) / Stop (running/paused) on own jobs; teachers on any job |
| `/admin` | teachers | Material presets (edit all fields, add, hide, reorder) and users' roles. Link hidden for others; RLS enforces it |

## Data

| Thing | Where |
|---|---|
| Materials | `materials` table (`slug` = editor material id, `settings` = `{cut, score, engrave, image}`); built-ins in `lib/materials.ts` are only a fallback (with a notice) |
| Designs | Row in `designs` (metadata) + scene JSON in Storage `designs/<uid>/<id>.json` + thumbnail `designs/<uid>/<id>.png`. A local auto-draft in localStorage guards against crashes |
| Jobs | Job JSON uploaded to Storage `jobs/<uid>/<id>.json` first, then the `jobs` row inserted (status `queued`). If the student already has an active job with the same name they choose **Replace** (`replace_queued_job()` cancels the old one and the new one takes its place in line) or **keep both** as "Name v2" |
| Live updates | Realtime on `jobs` and `machines`, with polling fallback |

## Layout

| Path | What |
|---|---|
| `lib/geometry/` | Affine matrices, bounds, curve flattening (0.05 mm), arcs/bulges. Pure. |
| `lib/import/` | SVG (units/DPI incl. Illustrator Save As + Export As, viewBox, transforms, CSS classes, embedded images), DXF, PNG/JPG (DPI), and Illustrator `.ai` / PDF via pdf.js (`pdf.ts` walks the operator list; `pdfjsBrowser.ts` loads the legacy build + Web Worker on demand). Importers return the file's grouping as an `ImportNode` tree. |
| `lib/job/` | `buildJob(scene, operations)`, `validateJob`, `estimateJob`; `bakeImage.ts` is browser-only. |
| `lib/operations.ts` | Colour/image → step rows, default order engrave → score → cut. |
| `lib/supabase/` | Browser client, env, and the proxy's session refresh. |
| `lib/auth.ts`, `lib/materials.ts`, `lib/storage.ts`, `lib/queue.ts`, `lib/admin.ts` | The **only** modules that talk to Supabase. UI components call these. |
| `lib/sceneTree.ts` | Groups: group/ungroup, editing inside a group, re-fitting group boxes. Pure; keeps every leaf's bed position exact. |
| `lib/queueModel.ts` | Pure job/machine logic (row mapping, which buttons show, heartbeat → offline). |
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
Double-click a group to pick things inside it; Esc or Done leaves.

Steps follow colours, so **Laser step** in the Arrange panel moves the selected lines to another
step by recolouring them; "New step" picks an unused colour and copies the old step's settings.

Editing: drag/handles, arrow keys (Shift ×10), Shift while rotating snaps 15°, Ctrl+Z / Ctrl+Shift+Z,
Ctrl+D duplicate, Del delete, Ctrl+A select all, Ctrl+G group, Ctrl+Shift+G ungroup, Ctrl+S save,
scroll to zoom, Space+drag or middle-drag to pan. Steps: drag a tile by its header (mouse or touch),
or focus it and press Alt+↑/↓; tiles collapse to a one-line summary (remembered for the session).

`test/contract.test.ts` builds a job from the fixtures into `../docs/contract/editor-job.json`,
which the agent's tests also compile. After an intended format change: `UPDATE_CONTRACT=1 npm test`.
