# Machine Job Format (`greenhill-job` v1)

The contract between the **web app** (which produces jobs) and the **machine agent** (which
runs them on the Lasersaur). The web app does all importing, placing, rotating and scaling;
by the time a job is queued, every coordinate is final.

## Conventions

- Units: **millimetres**. Speeds: **mm/min**. Power: **percent, 0–100**.
- Coordinates are **absolute bed coordinates**. Origin is the **top-left** of the bed
  (machine home), **x right, y toward the front** — the same orientation as SVG, so
  no y-flip is needed.
- Bed size comes from the machine profile (Lasersaur: 1220 × 610 mm). The agent rejects jobs
  with any geometry outside `[0, width] × [0, height]`.
- Passes run **in array order**. The web app is responsible for the default order
  (engrave → score → cut).

## Shape

```jsonc
{
  "format": "greenhill-job",
  "version": 1,
  "name": "keychain-v2",            // display name
  "airAssist": true,                // optional, default true
  "passes": [ /* Pass, ... */ ]
}
```

### Pass types

All passes share:

| field    | type   | notes                                                   |
|----------|--------|---------------------------------------------------------|
| `type`   | string | `"cut"`, `"score"`, `"engrave-fill"`, `"engrave-image"` |
| `speed`  | number | feed rate, mm/min, > 0                                  |
| `power`  | number | 0–100                                                   |
| `repeat` | int    | optional, default 1. Run the whole pass N times         |
| `label`  | string | optional, e.g. the color or operation name, for display |

#### `cut` and `score` — vector lines

Identical on the machine (score is just lower power / higher speed); the type is kept so the
UI and job log can show intent.

```jsonc
{ "type": "cut", "speed": 600, "power": 80,
  "polylines": [ [[x, y], [x, y], ...], ... ] }   // closed shapes repeat the first point at the end
```

The agent may reorder polylines and reverse their direction to reduce travel.

| field         | type    | default | meaning                                                   |
|---------------|---------|---------|-----------------------------------------------------------|
| `insideFirst` | boolean | `false` | `true`: cut everything inside a closed outline (holes, inner parts, open lines) before that outline, at every nesting level, so parts don't drop or shift before their insides are cut. Travel is still shortened within that rule. |

A polyline counts as closed when its last point equals its first (within 1e-6 mm); a shape is
inside one when its bounding box is within the outline's and most of a few sample points are
inside it (even-odd). Duplicate outlines all wait for what is inside them. The web app sets
`insideFirst: true` on `cut` passes; scores don't free parts, so they keep the shortest
travel. Jobs without the field run exactly as before.

The web app does kerf compensation and holding tabs itself (cut polylines arrive already offset
and split), and sends vector line / crosshatch fills as `score` passes of short lines, so the
agent needs nothing extra for them.

#### `engrave-fill` — filled vector shapes

```jsonc
{ "type": "engrave-fill", "speed": 3000, "power": 25, "pxsize": 0.2,
  "polygons": [ [ring, ring, ...], ... ] }   // each polygon = list of closed rings [[x,y],...]
```

- Fill rule is **even-odd** across all rings of a polygon (holes are just more rings).
- The agent generates scanlines `pxsize` apart with lead-in/out from the machine profile,
  following the raster options below.

#### `engrave-image` — bitmap raster

```jsonc
{ "type": "engrave-image", "speed": 3000, "power": 40, "pxsize": 0.2,
  "images": [ { "data": "data:image/png;base64,...", "x": 10, "y": 20,
                "width": 80, "height": 45 } ] }
```

- `x, y` = top-left corner on the bed; `width, height` = placed size in mm.
- The image is **already axis-aligned**: if the user rotated it, the web app bakes the
  rotation into a new PNG (white background) and sends the rotated bounding box.
- Grayscale meaning: black = full `power`, white = off. Alpha is composited onto white.
- Photo adjustments (dithering, brightness/contrast, invert) are already applied by the web
  app: the agent rasters the pixels it receives as-is.
- Rastered following the raster options below.

#### Raster options (`engrave-fill` and `engrave-image`, optional)

| field           | type    | default        | meaning                                                   |
|-----------------|---------|----------------|-----------------------------------------------------------|
| `direction`     | string  | `"horizontal"` | `"horizontal"`: lines run along x, stepping down in y. `"vertical"`: lines run along y, stepping across in x. |
| `bidirectional` | boolean | `true`         | `true`: alternate lines run in opposite directions (faster). `false`: every line runs the same way (left→right, or top→bottom), with a laser-off return. Cleanest edges. |

Jobs without these fields behave exactly as before. The agent rejects any other value.

## Validation (agent)

Reject the job (with a readable message shown to the user) if:
- `format`/`version` mismatch, unknown pass `type`, missing required fields;
- `speed <= 0`, `power` outside 0–100, `pxsize <= 0`;
- an optional field with the wrong type (e.g. `insideFirst` not a boolean);
- any point/image outside the bed.

## Example

```json
{
  "format": "greenhill-job", "version": 1, "name": "test square",
  "passes": [
    { "type": "engrave-fill", "speed": 3000, "power": 20, "pxsize": 0.2,
      "polygons": [ [ [[20,20],[40,20],[40,40],[20,40],[20,20]] ] ] },
    { "type": "cut", "speed": 600, "power": 80, "repeat": 1,
      "polylines": [ [[10,10],[50,10],[50,50],[10,50],[10,10]] ] }
  ]
}
```
