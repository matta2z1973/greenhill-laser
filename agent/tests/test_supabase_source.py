"""SupabaseJobSource against an in-memory fake of the Supabase REST/auth/storage APIs,
plus agent-level checks that web cancel/stop are honored (and can never start a job)."""

from __future__ import annotations

import dataclasses
import json
import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from greenhill_agent.agent import Agent, AgentError
from greenhill_agent.driveboard.driver import DriveboardMachine
from greenhill_agent.driveboard.simulator import SimulatedDriveboard
from greenhill_agent.jobsource import JobSourceError, RemoteFlags, SupabaseJobSource
from greenhill_agent.kiosk import create_app
from greenhill_agent.profile import MachineProfile

JOB = {"format": "greenhill-job", "version": 1, "name": "Coaster",
       "passes": [{"type": "cut", "speed": 600, "power": 80,
                   "polylines": [[[10, 10], [50, 10], [50, 50], [10, 50], [10, 10]]]}]}
HDR = {"X-Greenhill-Kiosk": "1"}


class FakeSupabase:
    """Just enough PostgREST/GoTrue/Storage behavior for the agent's calls."""

    def __init__(self) -> None:
        self.jobs: dict[str, dict[str, Any]] = {}
        self.files: dict[str, bytes] = {}
        self.machine: dict[str, Any] = {}
        self.require_approval = False  # machines.require_approval, embedded in job rows
        self.approvals: list[str] = []
        self.tokens_issued = 0
        self.valid_tokens: set[str] = set()
        self.calls: list[tuple[str, str]] = []

    def add_job(self, job_id: str, data: object = JOB, **row: Any) -> None:
        path = f"owner1/{job_id}.json"
        self.jobs[job_id] = {"id": job_id, "name": "Coaster", "machine_id": "lasersaur",
                             "status": "queued", "progress": 0, "stop_requested": False,
                             "error": None, "started_at": None, "finished_at": None,
                             "queued_at": f"2026-10-23T10:00:0{len(self.jobs)}+00:00",
                             "job_path": path, "owner": {"email": "kid@greenhill.org",
                                                          "full_name": None}, **row}
        self.files[path] = json.dumps(data).encode()

    def _issue(self) -> httpx.Response:
        self.tokens_issued += 1
        tok = f"tok{self.tokens_issued}"
        self.valid_tokens.add(tok)
        return httpx.Response(200, json={"access_token": tok, "refresh_token": f"ref{tok}",
                                         "expires_in": 3600})

    @staticmethod
    def _match(row: dict[str, Any], params: httpx.QueryParams) -> bool:
        for key, cond in params.multi_items():
            if key in ("select", "order"):
                continue
            op, _, val = cond.partition(".")
            if op == "eq" and str(row.get(key)) != val:
                return False
            if op == "in" and str(row.get(key)) not in val.strip("()").split(","):
                return False
            if op == "not" and val.startswith("in.") and \
                    str(row.get(key)) in val[3:].strip("()").split(","):
                return False
            if op in ("gte", "lt") and key in row and row[key] is not None:
                a, b = datetime.fromisoformat(row[key]), datetime.fromisoformat(val)
                if (op == "gte" and a < b) or (op == "lt" and a >= b):
                    return False
            if op in ("gte", "lt") and row.get(key) is None:
                return False
        return True

    def handler(self, req: httpx.Request) -> httpx.Response:
        path, params = req.url.path, req.url.params
        self.calls.append((req.method, path))
        if path == "/auth/v1/token":
            body = json.loads(req.content)
            if params["grant_type"] == "password":
                if body == {"email": "laser@greenhill.org", "password": "pw"}:
                    return self._issue()
                return httpx.Response(400, json={"error": "invalid_grant"})
            return self._issue() if body["refresh_token"].startswith("ref") else httpx.Response(400)
        if req.headers.get("authorization", "").removeprefix("Bearer ") not in self.valid_tokens:
            return httpx.Response(401, json={"message": "JWT expired"})
        if path == "/rest/v1/jobs":
            rows = [r for r in self.jobs.values() if self._match(r, params)]
            if req.method == "GET":
                field = params.get("order", "queued_at").split(".")[0]
                rows = sorted(rows, key=lambda r: r.get(field) or r["queued_at"])
                if "machine:machines" in params.get("select", ""):
                    rows = [{**r, "machine": {"require_approval": self.require_approval}} for r in rows]
                return httpx.Response(200, json=rows)
            if req.method == "PATCH":
                for r in rows:
                    r.update(json.loads(req.content))
                return httpx.Response(200, json=rows)
            if req.method == "DELETE":
                for r in rows:
                    del self.jobs[r["id"]]
                return httpx.Response(200, json=rows)
        if path == "/rest/v1/rpc/set_job_approval" and req.method == "POST":
            body = json.loads(req.content)
            row = self.jobs.get(body["job"])
            if row is None or row["status"] not in ("queued", "loaded"):
                return httpx.Response(400, json={"message": "That job is no longer waiting."})
            row["approved_at"] = "2026-10-30T12:00:00+00:00" if body["approved"] else None
            self.approvals.append(body["job"])
            return httpx.Response(204)
        if path == "/rest/v1/machines" and req.method == "PATCH":
            self.machine.update(json.loads(req.content))
            return httpx.Response(204)
        for bucket in ("jobs", "job-thumbs"):
            prefix = f"/storage/v1/object/{bucket}/"
            if path.startswith(prefix):
                key = f"{bucket}:{path.removeprefix(prefix)}" if bucket != "jobs" else path.removeprefix(prefix)
                if req.method == "DELETE":
                    self.files.pop(key, None)
                    return httpx.Response(200, json={})
                if key in self.files:
                    ctype = "image/png" if bucket == "job-thumbs" else "application/json"
                    return httpx.Response(200, content=self.files[key], headers={"content-type": ctype})
                return httpx.Response(404, json={"message": "Object not found"})
        return httpx.Response(404)


@pytest.fixture
def fake() -> FakeSupabase:
    return FakeSupabase()


def make_source(fake: FakeSupabase, clock: Any = time.time) -> SupabaseJobSource:
    return SupabaseJobSource("https://x.supabase.co", "anon", "laser@greenhill.org", "pw",
                             transport=httpx.MockTransport(fake.handler), clock=clock)


def test_missing_credentials_are_reported() -> None:
    with pytest.raises(JobSourceError, match="profile.local.json"):
        SupabaseJobSource("https://x.supabase.co", "anon", "", "")


def test_bad_password_is_reported(fake: FakeSupabase) -> None:
    src = SupabaseJobSource("https://x.supabase.co", "anon", "laser@greenhill.org", "nope",
                            transport=httpx.MockTransport(fake.handler))
    with pytest.raises(JobSourceError, match="sign-in failed"):
        src.list_queued()


def test_lists_only_queued_jobs_for_this_machine(fake: FakeSupabase) -> None:
    fake.add_job("a")
    fake.add_job("b", status="done")
    fake.add_job("c", machine_id="other")
    fake.add_job("d")
    queued = make_source(fake).list_queued()
    assert [q.id for q in queued] == ["a", "d"]
    assert queued[0].submitted_by == "kid@greenhill.org"


def test_claim_is_atomic_and_downloads_job(fake: FakeSupabase) -> None:
    fake.add_job("a")
    src = make_source(fake)
    assert src.claim("a") == JOB
    assert fake.jobs["a"]["status"] == "loaded"
    with pytest.raises(JobSourceError, match="canceled or is already loaded"):
        src.claim("a")


def test_cannot_claim_canceled_job(fake: FakeSupabase) -> None:
    fake.add_job("a", status="canceled")
    with pytest.raises(JobSourceError):
        make_source(fake).claim("a")
    assert fake.jobs["a"]["status"] == "canceled"


def test_failed_download_puts_job_back(fake: FakeSupabase) -> None:
    fake.add_job("a")
    fake.files.clear()
    with pytest.raises(JobSourceError, match="could not download"):
        make_source(fake).claim("a")
    assert fake.jobs["a"]["status"] == "queued"


def test_progress_lifecycle(fake: FakeSupabase) -> None:
    fake.add_job("a")
    src = make_source(fake)
    src.claim("a")
    src.report_progress("a", "running", 0.25)
    first_start = fake.jobs["a"]["started_at"]
    assert fake.jobs["a"]["status"] == "running" and fake.jobs["a"]["progress"] == 25.0
    src.report_progress("a", "running", 0.5)
    assert fake.jobs["a"]["started_at"] == first_start  # set once
    src.mark_done("a")
    assert fake.jobs["a"]["status"] == "done" and fake.jobs["a"]["finished_at"]


def test_progress_never_resurrects_canceled_job(fake: FakeSupabase) -> None:
    fake.add_job("a")
    src = make_source(fake)
    src.claim("a")
    fake.jobs["a"]["status"] = "canceled"  # owner canceled from the web
    src.report_progress("a", "loaded", 0.0)
    assert fake.jobs["a"]["status"] == "canceled"
    src.release("a")
    assert fake.jobs["a"]["status"] == "canceled"


def test_mark_failed_records_reason(fake: FakeSupabase) -> None:
    fake.add_job("a")
    src = make_source(fake)
    src.claim("a")
    src.mark_failed("a", "Door opened")
    assert fake.jobs["a"]["status"] == "failed" and fake.jobs["a"]["error"] == "Door opened"


def test_remote_flags(fake: FakeSupabase) -> None:
    fake.add_job("a")
    src = make_source(fake)
    assert src.remote_flags("a") == RemoteFlags()
    fake.jobs["a"]["stop_requested"] = True
    assert src.remote_flags("a").stop_requested
    fake.jobs["a"]["status"] = "canceled"
    assert src.remote_flags("a").canceled
    assert src.remote_flags("gone").canceled  # deleted by a teacher


def test_heartbeat_publishes_machine_status(fake: FakeSupabase) -> None:
    src = make_source(fake)
    src.heartbeat({"machine": {"connected": True, "ready": True, "door_open": False},
                   "run_state": "idle", "job": {"id": "a", "name": "Coaster"}, "message": "hi"})
    assert fake.machine["status"]["state"] == "idle"
    assert fake.machine["status"]["loaded_job_name"] == "Coaster"
    assert fake.machine["current_job_id"] == "a" and fake.machine["last_seen"]
    src.heartbeat({"machine": {"connected": False}, "run_state": "idle", "job": None})
    assert fake.machine["status"]["state"] == "offline" and fake.machine["current_job_id"] is None


def test_heartbeat_reports_limit_hit_as_error(fake: FakeSupabase) -> None:
    src = make_source(fake)
    src.heartbeat({"machine": {"connected": True, "stops": ["x1"],
                               "stop_messages": ["Limit switch hit (x1)"]},
                   "run_state": "idle", "job": None})
    assert fake.machine["status"]["state"] == "error"
    assert fake.machine["status"]["stop_messages"] == ["Limit switch hit (x1)"]
    # a plain Stop press is not an error
    src.heartbeat({"machine": {"connected": True, "stops": ["requested"]},
                   "run_state": "idle", "job": None})
    assert fake.machine["status"]["state"] == "idle"


def test_token_is_refreshed_before_expiry(fake: FakeSupabase) -> None:
    now = [1000.0]
    src = make_source(fake, clock=lambda: now[0])
    src.list_queued()
    assert fake.tokens_issued == 1
    now[0] += 3600 - 30  # inside the one-minute early-renewal window
    src.list_queued()
    assert fake.tokens_issued == 2


def test_revoked_token_is_retried_once(fake: FakeSupabase) -> None:
    src = make_source(fake)
    src.list_queued()
    fake.valid_tokens.clear()
    assert src.list_queued() == []
    assert fake.tokens_issued == 2


def test_network_error_becomes_job_source_error(fake: FakeSupabase) -> None:
    src = make_source(fake)
    src.list_queued()

    def down(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=req)

    src._http._transport = httpx.MockTransport(down)
    with pytest.raises(JobSourceError, match="cannot reach"):
        src.list_queued()


# ---------------------------------------------------------------------- agent level


class Rig:
    def __init__(self, fake: FakeSupabase) -> None:
        self.sim = SimulatedDriveboard()
        self.machine = DriveboardMachine(lambda: self.sim, reset_on_connect=False)
        self.machine.connect()
        self.fake = fake
        self.agent = Agent(self.machine, make_source(fake), MachineProfile())
        self.client = TestClient(create_app(self.agent), base_url="http://127.0.0.1:8765",
                                 client=("127.0.0.1", 50000))

    def wait(self, cond, timeout: float = 5.0) -> None:  # type: ignore[no-untyped-def]
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.agent.tick()
            if cond():
                return
            time.sleep(0.02)
        raise AssertionError("timed out; state: " + json.dumps(self.agent.snapshot(), default=str))


@pytest.fixture
def rig(fake: FakeSupabase) -> Iterator[Rig]:
    r = Rig(fake)
    r.wait(lambda: r.machine.status().ready)
    yield r
    r.machine.close()


def test_web_queue_job_runs_to_done(rig: Rig) -> None:
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is not None and rig.fake.jobs["a"]["status"] == "loaded"
    # loading never moves the machine; only the kiosk Start does
    assert not [e for e in rig.sim.state.executed if e[0] == "line"]
    assert rig.client.post("/api/start", headers=HDR).status_code == 200
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    assert rig.fake.jobs["a"]["status"] == "done"
    assert rig.fake.jobs["a"]["started_at"] is not None


def test_canceled_while_loaded_is_dropped(rig: Rig) -> None:
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    rig.fake.jobs["a"]["status"] = "canceled"
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is None
    assert "canceled" in rig.agent.state.message
    assert rig.fake.jobs["a"]["status"] == "canceled"


def test_start_refuses_job_canceled_since_last_poll(rig: Rig) -> None:
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    rig.fake.jobs["a"]["status"] = "canceled"
    with pytest.raises(AgentError, match="canceled"):
        rig.agent.start()
    assert rig.agent.state.run_state == "idle"
    assert not [e for e in rig.sim.state.executed if e[0] == "line"]


def test_web_stop_request_stops_running_job(rig: Rig) -> None:
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    rig.sim.hold = True  # keep the job running
    rig.agent.start()
    rig.fake.jobs["a"]["stop_requested"] = True
    rig.agent._last_progress_report = float("-inf")  # don't wait for the 1 s throttle
    rig.agent.tick()
    rig.sim.hold = False
    assert rig.agent.state.run_state == "idle"
    a = rig.fake.jobs["a"]
    assert a["status"] == "queued" and a["stop_requested"] is False  # back in line, not failed
    assert a["error"].startswith("Stopped from the web app")
    rig.wait(lambda: rig.machine.status().stops == frozenset({"requested"}))


def test_queue_outage_does_not_wedge_a_running_job(rig: Rig) -> None:
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    rig.agent.start()

    def down(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=req)

    rig.agent.source._http._transport = httpx.MockTransport(down)  # type: ignore[attr-defined]
    rig.wait(lambda: rig.agent.state.run_state == "idle")
    assert "Finished" in rig.agent.state.message


def test_archive_lists_finished_jobs_in_range(fake: FakeSupabase) -> None:
    fake.add_job("old", status="done", finished_at="2026-10-01T10:00:00+00:00")
    fake.add_job("new", status="failed", error="Door opened", finished_at="2026-10-23T10:00:00+00:00")
    fake.add_job("wait")
    src = make_source(fake)
    all_ = src.list_archive()
    assert {j.id for j in all_} == {"old", "new"}
    recent = src.list_archive(since=datetime(2026, 10, 20, tzinfo=timezone.utc))
    assert [(j.id, j.status, j.error) for j in recent] == [("new", "failed", "Door opened")]
    assert recent[0].submitted_by == "kid@greenhill.org"


def test_delete_removes_row_and_files_but_never_a_running_job(fake: FakeSupabase) -> None:
    fake.add_job("a", thumbnail_path="owner1/a.png")
    fake.files["job-thumbs:owner1/a.png"] = b"png"
    fake.add_job("b", status="running")
    src = make_source(fake)
    src.delete("a")
    assert "a" not in fake.jobs and "owner1/a.json" not in fake.files
    assert "job-thumbs:owner1/a.png" not in fake.files
    with pytest.raises(JobSourceError, match="running"):
        src.delete("b")
    assert "b" in fake.jobs


def test_thumbnail_from_storage_or_drawn_from_the_job(fake: FakeSupabase) -> None:
    fake.add_job("a", thumbnail_path="owner1/a.png")
    fake.files["job-thumbs:owner1/a.png"] = b"\x89PNG"
    fake.add_job("b", thumbnail_path=None)
    src = make_source(fake)
    assert src.thumbnail("a") == (b"\x89PNG", "image/png")
    data, ctype = src.thumbnail("b") or (b"", "")
    assert ctype == "image/svg+xml" and b"<path" in data
    assert src.thumbnail("missing") is None


def test_requeue_archived_job_goes_to_the_end(fake: FakeSupabase) -> None:
    fake.add_job("a", status="failed", error="boom", finished_at="2026-10-23T10:00:00+00:00")
    src = make_source(fake)
    assert src.requeue("a") == "a"
    a = fake.jobs["a"]
    assert a["status"] == "queued" and a["error"] is None and a["finished_at"] is None
    assert a["queued_at"] > "2026-10-23T10:00:09"
    with pytest.raises(JobSourceError, match="no longer in the archive"):
        src.requeue("a")


def test_stopped_job_keeps_its_place_with_a_note(fake: FakeSupabase) -> None:
    fake.add_job("a", status="running", stop_requested=True, started_at="x")
    src = make_source(fake)
    before = fake.jobs["a"]["queued_at"]
    src.requeue_stopped("a", "Stopped at the laser at 40%.")
    a = fake.jobs["a"]
    assert (a["status"], a["queued_at"], a["stop_requested"], a["started_at"]) == ("queued", before, False, None)
    assert src.list_queued()[0].note == "Stopped at the laser at 40%."


def test_queue_runs_in_queue_position_order_and_can_be_moved(fake: FakeSupabase) -> None:
    fake.add_job("a")
    fake.add_job("b")
    fake.add_job("c")
    for j in fake.jobs.values():
        j["queue_position"] = j["queued_at"]
    src = make_source(fake)
    assert [q.id for q in src.list_queued()] == ["a", "b", "c"]
    src.set_queue_position("c", datetime(2026, 10, 23, 9, 0, tzinfo=timezone.utc))
    assert [q.id for q in src.list_queued()] == ["c", "a", "b"]
    assert fake.jobs["c"]["queued_at"].startswith("2026-10-23T10:00")  # sent time unchanged
    fake.jobs["a"]["status"] = "running"
    with pytest.raises(JobSourceError, match="no longer in the queue"):
        src.set_queue_position("a", datetime(2026, 1, 1, tzinfo=timezone.utc))


# ---------------------------------------------------------------------- teacher approval

def test_queue_and_flags_report_missing_approval(fake: FakeSupabase) -> None:
    fake.add_job("a")
    fake.add_job("b", approved_at="2026-10-30T11:00:00+00:00")
    src = make_source(fake)
    assert [q.needs_approval for q in src.list_queued()] == [False, False]  # not required
    fake.require_approval = True
    assert [q.needs_approval for q in src.list_queued()] == [True, False]
    assert src.remote_flags("a").needs_approval and not src.remote_flags("b").needs_approval
    src.approve("a")
    assert fake.approvals == ["a"] and not src.remote_flags("a").needs_approval


def pin_rig(fake: FakeSupabase, pin: str | None = "4321") -> Rig:
    r = Rig(fake)
    r.agent.profile = dataclasses.replace(r.agent.profile, firmware_pin=pin)
    r.wait(lambda: r.machine.status().ready)
    return r


def test_unapproved_job_is_not_loaded_or_started(rig: Rig) -> None:
    rig.fake.require_approval = True
    rig.fake.add_job("a")
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is None and rig.fake.jobs["a"]["status"] == "queued"
    assert rig.agent.snapshot()["queue"][0]["needs_approval"] is True
    r = rig.client.post("/api/load/a", headers=HDR)
    assert r.status_code == 409 and "teacher approval" in r.json()["error"]
    assert rig.fake.jobs["a"]["status"] == "queued"  # never claimed
    assert rig.client.post("/api/start", headers=HDR).status_code == 409
    assert not [e for e in rig.sim.state.executed if e[0] == "line"]
    # a teacher approves it on the website: the next poll loads it, but only Start runs it
    rig.fake.jobs["a"]["approved_at"] = "2026-10-30T12:00:00+00:00"
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is not None and rig.agent.state.run_state == "idle"
    assert not [e for e in rig.sim.state.executed if e[0] == "line"]


def test_start_rechecks_approval_just_before_running(rig: Rig) -> None:
    rig.fake.require_approval = True
    rig.fake.add_job("a", approved_at="2026-10-30T11:00:00+00:00")
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is not None
    rig.fake.jobs["a"]["approved_at"] = None  # taken back since the last poll
    with pytest.raises(AgentError, match="teacher approval"):
        rig.agent.start()
    assert rig.agent.state.run_state == "idle"
    assert not [e for e in rig.sim.state.executed if e[0] == "line"]
    assert any("teacher approval" in b for b in rig.agent.start_blockers())
    # the next poll puts it back in line
    rig.agent.refresh_queue()
    assert rig.agent.state.loaded is None and rig.fake.jobs["a"]["status"] == "queued"
    assert "approval" in rig.agent.state.message


def test_kiosk_approves_with_the_teacher_pin(fake: FakeSupabase, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="greenhill_agent")
    fake.require_approval = True
    fake.add_job("a")
    rig = pin_rig(fake)
    try:
        rig.agent.refresh_queue()
        assert rig.agent.snapshot()["approval_pin_set"] is True
        bad = rig.client.post("/api/approve/a", headers=HDR, json={"pin": "0000"})
        assert bad.status_code == 409 and "Wrong PIN" in bad.json()["error"]
        assert fake.approvals == []
        assert rig.client.post("/api/approve/a", headers=HDR).status_code == 400  # no PIN sent
        ok = rig.client.post("/api/approve/a", headers=HDR, json={"pin": "4321"})
        assert ok.status_code == 200 and fake.approvals == ["a"]
        # approved and loaded (auto-load), but nothing moved: Start is still a separate press
        assert rig.agent.state.loaded is not None and rig.agent.state.run_state == "idle"
        assert not [e for e in rig.sim.state.executed if e[0] == "line"]
        text = " | ".join(rec.getMessage() for rec in caplog.records)
        assert "approve" in text and "4321" not in text and "0000" not in text
    finally:
        rig.machine.close()


def test_kiosk_approval_needs_a_configured_pin(fake: FakeSupabase) -> None:
    fake.require_approval = True
    fake.add_job("a")
    rig = pin_rig(fake, pin=None)
    try:
        assert rig.agent.snapshot()["approval_pin_set"] is False
        r = rig.client.post("/api/approve/a", headers=HDR, json={"pin": "1234"})
        assert r.status_code == 409 and "website" in r.json()["error"]
        assert fake.approvals == []
    finally:
        rig.machine.close()
