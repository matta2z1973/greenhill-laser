"""The agent: loads jobs from a JobSource, compiles them, runs them on a Machine.

Safety rule (docs/architecture.md): a job only ever *starts* through start(),
which is reachable only from the kiosk page on 127.0.0.1 (button or USB key).
Everything else here (polling, loading, progress) never moves the machine.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .compiler import CompiledJob, JobValidationError, compile_job, estimate, format_duration
from .driveboard.protocol import STOP_MESSAGES
from .jobsource import JobSource, JobSourceError, RemoteFlags
from .preview import bed_svg, thumbnail_svg
from .machine import Machine
from .ops import Absolute, Move, SetFeedrate, SetIntensity
from .profile import MachineProfile

log = logging.getLogger(__name__)


class AgentError(Exception):
    """An operator action was refused; the message is shown on the kiosk."""


@dataclass
class LoadedJob:
    id: str
    compiled: CompiledJob
    summary: dict[str, Any]
    job: dict[str, Any] = field(default_factory=dict)  # the greenhill-job, for the bed preview


@dataclass
class AgentState:
    loaded: LoadedJob | None = None
    run_state: str = "idle"  # idle | running | paused
    message: str = ""  # last notable event, shown on the kiosk
    message_is_error: bool = False
    failed_loads: dict[str, str] = field(default_factory=dict)  # job id -> reason


def summarize(compiled: CompiledJob) -> dict[str, Any]:
    stats = estimate(compiled.ops)
    return {
        "name": compiled.name,
        "air_assist": compiled.air_assist,
        "passes": [
            {"index": p.index, "type": p.type, "label": p.label, "speed": p.speed,
             "power": p.power, "repeat": p.repeat, "items": p.items, "lines": p.lines}
            for p in compiled.passes
        ],
        "travel_mm": round(stats.travel_mm, 1),
        "laser_mm": round(stats.laser_mm, 1),
        "est_seconds": round(stats.seconds),
        "est_time": format_duration(stats.seconds),
        "laser_bounds": stats.laser_bounds.as_list(),
        "motion_bounds": stats.motion_bounds.as_list(),
        "warnings": list(compiled.warnings),
    }


class Agent:
    def __init__(self, machine: Machine, source: JobSource, profile: MachineProfile, *,
                 auto_load: bool = True, clock: Callable[[], float] = time.monotonic) -> None:
        self.machine = machine
        self.source = source
        self.profile = profile
        self.auto_load = auto_load
        self._clock = clock
        self.lock = threading.RLock()
        self.state = AgentState()
        self._queue_cache: list[dict[str, Any]] = []
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._last_progress_report = 0.0
        self._last_reconnect = float("-inf")
        self._head_target: tuple[float, float] | None = None  # last jog/move sent, while moving
        self._requeue_pending = False  # a stopped job went back: refresh the queue soon

    # ------------------------------------------------------------------ background

    def start_background(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="agent", daemon=True)
        self._thread.start()

    def shutdown(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
        self.machine.close()

    def _loop(self) -> None:
        last_poll = float("-inf")
        while not self._stop_event.is_set():
            try:
                self.tick()
                now = self._clock()
                if self._requeue_pending or now - last_poll >= self.profile.job_source.poll_seconds:
                    self._requeue_pending = False
                    self.refresh_queue()
                    self._quietly(self.source.heartbeat, self.snapshot())
                    last_poll = now
            except Exception:  # keep the agent alive; the kiosk shows the message
                log.exception("agent loop error")
            self._stop_event.wait(0.2)

    def tick(self) -> None:
        """Watch the running job, reconnect the machine, auto-load the next job."""
        with self.lock:
            st = self.machine.status()
            if not st.connected and self.state.run_state == "idle":
                self._try_reconnect()
            if self.state.run_state in ("running", "paused"):
                self._watch_running(st)

    def _try_reconnect(self) -> None:
        now = self._clock()
        if now - self._last_reconnect < 5.0:
            return
        self._last_reconnect = now
        try:
            self.machine.connect()
            log.info("machine connected")
        except Exception as e:
            log.debug("machine connect failed: %s", e)

    def _watch_running(self, st) -> None:
        loaded = self.state.loaded
        assert loaded is not None
        if not st.connected:
            self._finish_failed("Lost connection to the machine")
            return
        if self.machine.job_finished():
            if st.stops:
                reason = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
                self._finish_failed(f"Machine stopped: {reason}")
            else:
                job_name = loaded.compiled.name
                self._quietly(self.source.mark_done, loaded.id)
                self.state = AgentState(message=f'Finished "{job_name}"',
                                        failed_loads=self.state.failed_loads)
            return
        now = self._clock()
        if now - self._last_progress_report >= 1.0:
            self._last_progress_report = now
            flags = self._remote_flags(loaded.id)
            if flags.canceled:  # deleted or canceled from the web while cutting
                self.machine.stop()
                self._finish_failed("Canceled from the web app")
                return
            if flags.stop_requested:
                self._finish_stopped("Stopped from the web app", st.progress)
                return
            self._quietly(self.source.report_progress, loaded.id, self.state.run_state, st.progress)

    def _quietly(self, fn: Callable[..., Any], *args: Any) -> Any:
        """Queue updates are best effort: a network hiccup must never wedge the machine."""
        try:
            return fn(*args)
        except Exception as e:
            log.warning("job queue update failed (%s): %s", getattr(fn, "__name__", fn), e)
            return None

    def _remote_flags(self, job_id: str) -> RemoteFlags:
        return self._quietly(self.source.remote_flags, job_id) or RemoteFlags()

    def _finish_stopped(self, reason: str, progress: float) -> None:
        """Stop the machine and put the job back in the queue: a Stop means "not now", not
        "this job is broken" (limit and firmware errors still fail it)."""
        self.machine.stop()
        loaded = self.state.loaded
        # progress counts bytes sent to the firmware, which runs ahead of the head; only quote
        # it when part of the job was never sent
        pct = round(max(0.0, min(progress, 1.0)) * 100)
        where = f" at {pct}%" if 0 < pct < 100 else ""
        if loaded is not None:
            self._quietly(self.source.requeue_stopped, loaded.id,
                          f"{reason}{where}. Check the material before running it again.")
            msg = f'Stopped "{loaded.compiled.name}"{where}. It\'s back in the queue.'
        else:
            msg = reason
        self.state = AgentState(message=msg, failed_loads=self.state.failed_loads)
        self._requeue_pending = True

    def _finish_failed(self, reason: str) -> None:
        loaded = self.state.loaded
        if loaded is not None:
            self._quietly(self.source.mark_failed, loaded.id, reason)
        self.state = AgentState(message=reason, message_is_error=True,
                                failed_loads=self.state.failed_loads)

    # ------------------------------------------------------------------ queue

    def refresh_queue(self) -> None:
        try:
            queued = self.source.list_queued()
        except Exception as e:
            log.error("listing jobs failed: %s", e)
            return
        with self.lock:
            self._queue_cache = [
                {"id": q.id, "name": q.name, "submitted_by": q.submitted_by,
                 "submitted_at": q.submitted_at.isoformat() if q.submitted_at else None,
                 "est_seconds": q.est_seconds, "est_time": format_duration(q.est_seconds)
                 if q.est_seconds else None, "material": q.material, "note": q.note,
                 "error": self.state.failed_loads.get(q.id)}
                for q in queued
            ]
            loaded = self.state.loaded
            if loaded is not None and self.state.run_state == "idle" \
                    and self._remote_flags(loaded.id).canceled:
                # canceled from the web while waiting at the kiosk: drop it so nobody starts it
                self.state.loaded = None
                self.state.message = f'"{loaded.compiled.name}" was canceled from the web app'
                self.state.message_is_error = False
            if self.auto_load and self.state.loaded is None and self.state.run_state == "idle":
                for q in queued:
                    if q.id not in self.state.failed_loads:
                        try:
                            self.load(q.id)
                        except AgentError:
                            continue
                        break

    def load(self, job_id: str) -> None:
        """Claim and compile a job so it is ready to start. Never moves the machine."""
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot change jobs while one is running")
            if self.state.loaded is not None:
                self.unload()
            try:
                job = self.source.claim(job_id)
            except JobSourceError as e:
                self.state.failed_loads[job_id] = str(e)
                raise AgentError(str(e)) from e
            try:
                compiled = compile_job(job, self.profile)
            except JobValidationError as e:
                self.source.mark_failed(job_id, str(e))
                self.state.failed_loads[job_id] = str(e)
                self.state.message, self.state.message_is_error = str(e), True
                raise AgentError(str(e)) from e
            except Exception as e:  # compiler bug: don't wedge the queue on it
                log.exception("compiling %s failed", job_id)
                self.source.release(job_id)
                self.state.failed_loads[job_id] = f"Internal error compiling job: {e}"
                raise AgentError(f"Internal error compiling job: {e}") from e
            summary = summarize(compiled)
            # who sent it, so the person at the laser knows whose material to put in
            summary["submitted_by"] = next(
                (q["submitted_by"] for q in self._queue_cache if q["id"] == job_id), None)
            self.state.loaded = LoadedJob(job_id, compiled, summary, job)
            self._queue_cache = [q for q in self._queue_cache if q["id"] != job_id]
            self.state.message, self.state.message_is_error = f'Loaded "{compiled.name}"', False
            self.source.report_progress(job_id, "loaded", 0.0)

    def unload(self) -> None:
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot unload a running job; stop it first")
            if self.state.loaded is not None:
                self.source.release(self.state.loaded.id)
                self.state.loaded = None

    def delete(self, job_id: str) -> None:
        """Delete a waiting or finished job from the kiosk. A loaded job is unloaded first;
        a running one must be stopped first."""
        with self.lock:
            loaded = self.state.loaded
            if loaded is not None and loaded.id == job_id:
                if self.state.run_state != "idle":
                    raise AgentError("Stop the job before deleting it")
                self.unload()
            try:
                self.source.delete(job_id)
            except JobSourceError as e:
                raise AgentError(str(e)) from e
            self.state.failed_loads.pop(job_id, None)
            self._queue_cache = [q for q in self._queue_cache if q["id"] != job_id]
            self.state.message, self.state.message_is_error = "Job deleted", False

    def archive(self, since: datetime | None = None, until: datetime | None = None) -> list[dict[str, Any]]:
        try:
            jobs = self.source.list_archive(since, until)
        except JobSourceError as e:
            raise AgentError(f"Could not load finished jobs: {e}") from e
        return [{"id": j.id, "name": j.name, "status": j.status, "submitted_by": j.submitted_by,
                 "finished_at": j.finished_at.isoformat() if j.finished_at else None,
                 "error": j.error, "material": j.material} for j in jobs]

    def thumbnail(self, job_id: str) -> tuple[bytes, str] | None:
        with self.lock:
            loaded = self.state.loaded
        if loaded is not None and loaded.id == job_id:
            # claimed jobs leave the folder queue, so draw it from what we hold
            return thumbnail_svg(loaded.job).encode(), "image/svg+xml"
        return self.source.thumbnail(job_id)

    def loaded_bed_svg(self) -> str | None:
        with self.lock:
            loaded = self.state.loaded
        if loaded is None:
            return None
        return bed_svg(loaded.job, self.profile.bed_width, self.profile.bed_height)

    # ------------------------------------------------------------------ operator actions

    def start_blockers(self) -> list[str]:
        with self.lock:
            why = []
            if self.state.loaded is None:
                why.append("No job loaded")
            if self.state.run_state != "idle":
                why.append("A job is already running")
            why.extend(self.machine.status().start_blockers())
            return list(dict.fromkeys(why))  # agent and firmware can report the same reason

    def start(self, clear_timeout: float = 3.0) -> None:
        """Start the loaded job. Only the local kiosk may call this."""
        with self.lock:
            why = self.start_blockers()
            if why:
                raise AgentError("Cannot start: " + "; ".join(why))
            if self.machine.status().only_user_stop:
                self._leave_user_stop(clear_timeout)
                why = self.start_blockers()
                if why:
                    raise AgentError("Cannot start: " + "; ".join(why))
            loaded = self.state.loaded
            assert loaded is not None
            if self._remote_flags(loaded.id).canceled:
                self.state.loaded = None
                raise AgentError(f'"{loaded.compiled.name}" was canceled from the web app')
            self.machine.run(loaded.compiled.ops)
            self.state.run_state = "running"
            self.state.message, self.state.message_is_error = f'Running "{loaded.compiled.name}"', False
            self._last_progress_report = self._clock()
            self._quietly(self.source.report_progress, loaded.id, "running", 0.0)

    def _leave_user_stop(self, timeout: float) -> None:
        """A previous Stop left the firmware in stop mode. Leave it and wait for a clean
        status frame: a stale frame still carrying the stop flag would otherwise make the
        driver throw the next commands away. Call with the lock held."""
        self.machine.clear_stop()
        deadline = self._clock() + timeout
        while True:
            self.lock.release()
            try:
                time.sleep(0.05)
            finally:
                self.lock.acquire()
            st = self.machine.status()
            if st.connected and st.ready and not st.stops:
                return
            if self._clock() > deadline:
                raise AgentError("Machine did not leave stop mode; try Home")

    def move_to(self, x: float, y: float, clear_timeout: float = 3.0) -> None:
        """Move the head (laser off, seek rate), clamped to the bed. Kiosk only, like the old
        app's move tool; refused during a job and after a limit/firmware error until Home."""
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot move the head while a job is running")
            st = self.machine.status()
            if not st.connected:
                raise AgentError("Machine not connected")
            if st.stops and not st.only_user_stop:
                reasons = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
                raise AgentError(f"Home the machine first ({reasons})")
            if st.paused:
                raise AgentError("Machine is paused")
            if st.only_user_stop:
                self._leave_user_stop(clear_timeout)
            x = round(min(max(float(x), 0.0), self.profile.bed_width), 2)
            y = round(min(max(float(y), 0.0), self.profile.bed_height), 2)
            # Explicit zero power and absolute mode, whatever the last job left set.
            self.machine.run([SetIntensity(0), SetFeedrate(self.profile.seekrate), Absolute(),
                              Move(x, y)])
            self._head_target = (x, y)
            self.state.message, self.state.message_is_error = f"Moving head to {x:g}, {y:g} mm", False

    def jog(self, dx: float, dy: float) -> None:
        """Move the head by dx, dy mm. Quick repeated jogs add up from the last target, not
        from wherever the head happens to be mid-move."""
        with self.lock:
            st = self.machine.status()
            moving = st.busy and self._head_target is not None
            bx, by = self._head_target if moving else (st.pos[0], st.pos[1])
            self.move_to(bx + float(dx), by + float(dy))

    def pause(self) -> None:
        with self.lock:
            if self.state.run_state != "running":
                raise AgentError("Nothing is running")
            self.machine.pause()
            self.state.run_state = "paused"

    def resume(self) -> None:
        with self.lock:
            if self.state.run_state != "paused":
                raise AgentError("Not paused")
            self.machine.unpause()
            self.state.run_state = "running"

    def stop(self) -> None:
        """Stop is always allowed. A stopped job goes back to the queue."""
        with self.lock:
            if self.state.run_state in ("running", "paused"):
                self._finish_stopped("Stopped at the laser", self.machine.status().progress)
            else:
                self.machine.stop()

    def manual_refresh(self) -> None:
        """Refresh button: fetch the queue now and say so (the kiosk shows the agent's message)."""
        self.refresh_queue()
        with self.lock:
            n = len(self._queue_cache)
            self.state.message = f"Queue refreshed: {n} waiting" if n != 1 else "Queue refreshed: 1 waiting"
            self.state.message_is_error = False

    def move_in_queue(self, job_id: str, to: int) -> None:
        """Move a queued job to position `to` (0 = next up). Its new sort key sits between its
        new neighbours, so nothing else in the queue changes."""
        try:
            queued = self.source.list_queued()
        except JobSourceError as e:
            raise AgentError(str(e)) from e
        job = next((q for q in queued if q.id == job_id), None)
        if job is None:
            raise AgentError("That job is no longer in the queue")
        rest = [q for q in queued if q.id != job_id]
        to = max(0, min(int(to), len(rest)))
        key = lambda q: q.position or q.submitted_at or datetime.now(timezone.utc)  # noqa: E731
        if not rest:
            return
        if to == 0:
            pos = key(rest[0]) - timedelta(seconds=1)
        elif to == len(rest):
            pos = key(rest[-1]) + timedelta(seconds=1)
        else:
            a, b = key(rest[to - 1]), key(rest[to])
            pos = a + (b - a) / 2
        try:
            self.source.set_queue_position(job_id, pos)
        except JobSourceError as e:
            raise AgentError(str(e)) from e
        self.refresh_queue()

    def requeue(self, job_id: str, load: bool = False) -> None:
        """Put an archived job back at the end of the queue (and optionally load it)."""
        try:
            new_id = self.source.requeue(job_id)
        except JobSourceError as e:
            raise AgentError(str(e)) from e
        self.refresh_queue()
        with self.lock:
            self.state.message, self.state.message_is_error = "Job is back in the queue", False
        if load:
            self.load(new_id)

    def home(self) -> None:
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot home while a job is running")
            st = self.machine.status()
            if not st.connected:
                raise AgentError("Machine not connected")
            self.machine.home()

    # ------------------------------------------------------------------ view

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            st = self.machine.status()
            loaded = self.state.loaded
            return {
                "machine": {
                    "connected": st.connected, "ready": st.ready, "busy": st.busy,
                    "paused": st.paused, "pos": list(st.pos), "firmware": st.firmware_version,
                    "door_open": st.door_open, "chiller_off": st.chiller_off,
                    "stops": sorted(st.stops),
                    "stop_messages": [STOP_MESSAGES.get(k, k) for k in sorted(st.stops)],
                    "progress": st.progress,
                },
                "run_state": self.state.run_state,
                "job": None if loaded is None else {"id": loaded.id, **loaded.summary},
                "queue": list(self._queue_cache),
                "message": self.state.message,
                "message_is_error": self.state.message_is_error,
                "start_blockers": self.start_blockers(),
                "start_keys": list(self.profile.kiosk.start_keys),
                "bed": [self.profile.bed_width, self.profile.bed_height],
            }
