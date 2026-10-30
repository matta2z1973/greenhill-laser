"""Contract with the web editor: docs/contract/editor-job.json is written by the editor's own
test (web/test/contract.test.ts) from real sample files, so this proves a job the editor
produces today validates and compiles here."""

from __future__ import annotations

import json
from pathlib import Path

from greenhill_agent.compiler import compile_job
from greenhill_agent.profile import MachineProfile

CONTRACT = Path(__file__).resolve().parents[2] / "docs" / "contract" / "editor-job.json"


def test_editor_job_compiles() -> None:
    job = json.loads(CONTRACT.read_text(encoding="utf-8"))
    compiled = compile_job(job, MachineProfile())
    assert compiled.name == "contract"
    assert compiled.ops, "compiled to an empty command stream"
    types = {p["type"] for p in job["passes"]}
    assert {"engrave-image", "engrave-fill", "cut"} <= types


def test_editor_cuts_inside_first() -> None:
    job = json.loads(CONTRACT.read_text(encoding="utf-8"))
    for p in job["passes"]:
        if p["type"] == "cut":
            assert p.get("insideFirst") is True
        else:
            assert "insideFirst" not in p  # scores don't drop parts
