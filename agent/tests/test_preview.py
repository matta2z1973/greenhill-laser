"""Kiosk pictures of a job use each pass's design colour (from its label), not one per type."""

from __future__ import annotations

from greenhill_agent.preview import bed_svg, label_color, thumbnail_svg


def test_label_colors_match_the_editor() -> None:
    assert label_color("Cut – Red") == "#FF0000"
    assert label_color("Cut – Black") == "#000000"
    assert label_color("Cut – Purple (#1C008C)") == "#1C008C"
    assert label_color("Raster – Cyan (#00aeef)") == "#00AEEF"
    assert label_color("Score – #12ab34") == "#12AB34"
    assert label_color("Raster – photo.png") is None
    assert label_color("Cut") is None and label_color(None) is None


def job() -> dict:
    line = [[[0, 0], [10, 0], [10, 10]]]
    return {"passes": [
        {"type": "cut", "label": "Cut – Red", "polylines": line},
        {"type": "cut", "label": "Cut – Black", "polylines": line},
        {"type": "score", "polylines": line},  # no label: the type colour
    ]}


def test_two_cuts_in_different_colours_are_drawn_apart() -> None:
    thumb = thumbnail_svg(job())
    assert 'stroke="#FF0000"' in thumb and 'stroke="#000000"' in thumb
    assert 'stroke="#1e88e5"' in thumb  # unlabelled score: blue as before
    bed = bed_svg(job(), 1220, 610)
    # dark bed map: black is lightened so it shows, and still differs from red
    assert 'stroke="#FF0000"' in bed and 'stroke="#999999"' in bed


def test_white_is_darkened_on_white_thumbnails() -> None:
    j = {"passes": [{"type": "cut", "label": "Cut – White", "polylines": [[[0, 0], [5, 5]]]}]}
    assert 'stroke="#8C8C8C"' in thumbnail_svg(j)
