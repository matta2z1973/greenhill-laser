from __future__ import annotations

import json
from pathlib import Path

import pytest

from greenhill_agent.__main__ import main

GOLDEN = Path(__file__).parent / "golden"


def test_compile_dry_run(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["compile", str(GOLDEN / "cases" / "paths_multi.json"), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert 'Job "paths"' in out
    assert '1. score "blue": 2000 mm/min @ 20%' in out
    assert "2. cut \"red\": 450 mm/min @ 100% x2" in out
    assert "Est. time:" in out and "Laser bounds:" in out and "Machine bytes:" in out


def test_compile_writes_bytes(tmp_path: Path) -> None:
    out = tmp_path / "job.bin"
    assert main(["compile", str(GOLDEN / "cases" / "cut_square.json"), "-o", str(out)]) == 0
    assert out.read_bytes() == (GOLDEN / "expected" / "cut_square.bin").read_bytes()


def test_compile_invalid_job(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"format": "greenhill-job", "version": 1, "name": "x",
                               "passes": [{"type": "cut", "speed": 0, "power": 50, "polylines": []}]}))
    assert main(["compile", str(bad), "--dry-run"]) == 1
    assert '"speed" must be a number > 0' in capsys.readouterr().err


def test_list_ports(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    import greenhill_agent.transport as t

    monkeypatch.setattr(t, "list_serial_ports",
                        lambda: [("COM3", "Arduino Uno (COM3)", "USB VID:PID=2341:0043")])
    assert main(["list-ports"]) == 0
    assert "COM3" in capsys.readouterr().out
