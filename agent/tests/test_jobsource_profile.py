from __future__ import annotations

import json
from pathlib import Path

import pytest

from greenhill_agent.jobsource import JobSourceError, LocalFolderJobSource
from greenhill_agent.profile import MachineProfile, load_profile

JOB = {"format": "greenhill-job", "version": 1, "name": "Keychain",
       "passes": [{"type": "cut", "speed": 600, "power": 80, "polylines": [[[1, 1], [2, 2]]]}]}


def write(folder: Path, name: str, data: object) -> None:
    (folder / name).write_text(json.dumps(data) if not isinstance(data, str) else data, encoding="utf-8")


def test_folder_source_lifecycle(tmp_path: Path) -> None:
    write(tmp_path, "a.json", JOB)
    write(tmp_path, "b.json", "{not json")
    write(tmp_path, "notes.txt", "ignored")
    src = LocalFolderJobSource(tmp_path)
    queued = src.list_queued()
    assert [(q.id, q.name) for q in queued] == [("a.json", "Keychain"), ("b.json", "b")]

    assert src.claim("a.json") == JOB
    assert [q.id for q in src.list_queued()] == ["b.json"]
    with pytest.raises(JobSourceError, match="already claimed"):
        src.claim("a.json")
    src.report_progress("a.json", "running", 0.5)
    assert src.progress["a.json"] == ("running", 0.5, "")
    src.mark_done("a.json")
    assert not (tmp_path / "a.json").exists()
    assert len(list((tmp_path / "done").glob("a.*.json"))) == 1

    with pytest.raises(JobSourceError, match="not readable JSON"):
        src.claim("b.json")
    src.mark_failed("b.json", "broken file")
    errs = list((tmp_path / "failed").glob("*.error.txt"))
    assert len(errs) == 1 and errs[0].read_text(encoding="utf-8").strip() == "broken file"
    assert src.list_queued() == []


def test_folder_source_release_requeues(tmp_path: Path) -> None:
    write(tmp_path, "a.json", JOB)
    src = LocalFolderJobSource(tmp_path)
    src.claim("a.json")
    src.release("a.json")
    assert [q.id for q in src.list_queued()] == ["a.json"]


@pytest.mark.parametrize("bad", ["../x.json", "sub/x.json", "x.txt", "..\\x.json"])
def test_folder_source_rejects_path_escape(tmp_path: Path, bad: str) -> None:
    with pytest.raises(JobSourceError):
        LocalFolderJobSource(tmp_path).claim(bad)


def test_missing_folder_lists_nothing(tmp_path: Path) -> None:
    assert LocalFolderJobSource(tmp_path / "nope").list_queued() == []


def test_default_profile_matches_old_config_defaults() -> None:
    prof = load_profile(local=None)
    assert (prof.bed_width, prof.bed_height) == (1220, 610)
    assert prof.seekrate == 6000 and prof.pxsize == 0.4
    assert prof.fill_leadin == 10 and prof.raster_leadin == 20
    assert prof.baudrate == 57600 and prof.raster_bidir_offset_mm == 0
    assert prof.kiosk.host == "127.0.0.1" and "Space" in prof.kiosk.start_keys
    assert prof.to_dict() == MachineProfile(name=prof.name).to_dict()


def test_local_override_merges(tmp_path: Path) -> None:
    local = tmp_path / "profile.local.json"
    local.write_text(json.dumps({"serial_port": "COM3", "kiosk": {"port": 9000},
                                 "raster_bidir_offset_mm": 0.15}), encoding="utf-8")
    prof = load_profile(local=local)
    assert prof.serial_port == "COM3" and prof.raster_bidir_offset_mm == 0.15
    assert prof.kiosk.port == 9000 and prof.kiosk.host == "127.0.0.1"


def test_profile_rejects_typos_and_bad_values() -> None:
    with pytest.raises(ValueError, match="seek_rate"):
        MachineProfile.from_dict({"seek_rate": 5000})
    with pytest.raises(ValueError, match="pxsize"):
        MachineProfile.from_dict({"pxsize": 0})
    with pytest.raises(ValueError, match="raster_bidir_offset_mm"):
        MachineProfile.from_dict({"raster_bidir_offset_mm": 12})
