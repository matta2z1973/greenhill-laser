"""Write the greenhill-job inputs for the golden tests into cases/ (Python 3).

Run once after changing a case; then run make_golden.py with Python 2.7 to
regenerate the expected bytes from the old driveboardapp code.

Rules for cases (so the old code is a valid reference):
- integer `power` values (the old app sent 255*p/100 with Python 2 int division);
- image sizes that are exact multiples of pxsize in float math (2.4/0.4 is 5.999...);
- grayscale images (RGB->L rounding changed between Pillow versions);
- image pixel dimensions equal to the raster grid, so resizing is the identity and
  Pillow version differences can't matter; no all-white rows (we skip those);
- images in the last pass (the py2 script doesn't track the head after a raster
  pass, which only matters for ordering a following cut pass).
"""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent


def png_data_url(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def gradient(w: int, h: int, mode: str) -> Image.Image:
    img = Image.new(mode, (w, h))
    for y in range(h):
        for x in range(w):
            v = (x * 6 + y * 37) % 250  # never 254/255, so no row is all white
            img.putpixel((x, y), v if mode == "L" else (v, (v * 3) % 250, 255 - v))
    return img


def job(name: str, passes: list, air: bool | None = None) -> dict:
    j: dict = {"format": "greenhill-job", "version": 1, "name": name}
    if air is not None:
        j["airAssist"] = air
    j["passes"] = passes
    return j


CASES = {
    # docs/job-format.md example, cut pass only
    "cut_square": job("square", [
        {"type": "cut", "speed": 600, "power": 80, "repeat": 1,
         "polylines": [[[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]]},
    ]),
    # path ordering: reversal, equal-distance ties (both first points 50 mm from
    # the origin), decimals needing rounding, a second pass starting from the
    # first pass's end point
    "paths_multi": job("paths", [
        {"type": "score", "speed": 2000, "power": 20, "label": "blue",
         "polylines": [
             [[300.5, 200.25], [250.125, 220.0625]],
             [[30, 40], [60, 40]],
             [[40, 30], [40, 80]],
             [[120.12345, 80.98765], [130.5555, 90.4444], [140.0001, 80.0009], [120.12345, 80.98765]],
             [[600, 500], [610, 505], [620, 500]],
             [[5.0004, 5.0006], [5.0014, 15.9996]],
         ]},
        {"type": "cut", "speed": 450, "power": 100, "label": "red", "repeat": 2,
         "polylines": [
             [[700, 300], [720, 300], [720, 320], [700, 320], [700, 300]],
             [[100, 100], [150, 100], [150, 150], [100, 150], [100, 100]],
             [[0, 0], [1220, 610]],
         ]},
    ]),
    # no air assist, repeat, non-round speed and a power whose 255*p/100 isn't whole
    "no_air_repeat": job("no air", [
        {"type": "cut", "speed": 1234.5, "power": 33, "repeat": 3,
         "polylines": [[[20, 20], [25, 30], [30, 20]], [[200, 20], [210, 20]]]},
    ], air=False),
    # a 1-row image: no right-to-left row exists, so old and new must match exactly
    "image_one_row": job("one row", [
        {"type": "engrave-image", "speed": 3000, "power": 40, "pxsize": 0.4,
         "images": [{"data": png_data_url(gradient(40, 1, "L")), "x": 100, "y": 50,
                     "width": 8, "height": 0.4}]},
    ]),
    # multi-row images: L->R rows identical, R->L rows differ only by the fix;
    # first image too close to x=0 (lead-in clamped), second to x=1220 (lead-out
    # clamped). Both grayscale: Pillow 6.2 (old) and current Pillow round RGB->L
    # differently by one level, which is a library difference, not ours.
    "image_bidir": job("bidir", [
        {"type": "cut", "speed": 600, "power": 60,
         "polylines": [[[50, 50], [60, 50], [60, 60], [50, 60], [50, 50]]]},
        {"type": "engrave-image", "speed": 3000, "power": 50, "pxsize": 0.4,
         "images": [
             {"data": png_data_url(gradient(40, 5, "L")), "x": 10, "y": 100, "width": 8, "height": 2},
             {"data": png_data_url(gradient(30, 5, "L")), "x": 1210, "y": 300, "width": 6, "height": 2},
         ]},
    ]),
}


def main() -> None:
    out = HERE / "cases"
    out.mkdir(exist_ok=True)
    for name, data in CASES.items():
        (out / f"{name}.json").write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
        print("wrote", name)


if __name__ == "__main__":
    main()
