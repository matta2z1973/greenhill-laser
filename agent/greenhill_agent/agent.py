"""The agent: loads jobs from a JobSource, compiles them, runs them on a Machine.

Safety rule (docs/architecture.md): a job only ever *starts* through start(),
which is reachable only from the kiosk page on 127.0.0.1 (button or USB key).
Everything else here (polling, loading, progress) never moves the machine.
"""

from __future__ import annotations

import dataclasses
import hmac
from pathlib import Path
import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import quote

from .calibration import BedCalibration, CalibrationStore
from .compiler import CompiledJob, JobValidationError, compile_job, estimate, format_duration
from .driveboard.protocol import LIMIT_STOP_KEYS, STOP_MESSAGES
from .firmware import FirmwareError, FirmwareStore, Runner, subprocess_runner
from .fit import fit_to_bed, shift_job
from .jobsource import JobSource, JobSourceError, RemoteFlags
from .kiosk_browser import KioskBrowser
from .preview import bed_svg, job_bounds, thumbnail_svg
from .machine import Machine, MachineStatus, limit_names
from .ops import Absolute, Move, SetFeedrate, SetIntensity
from .profile import AGENT_DIR, MachineProfile

REPLACED_NOTE = "Replaced by an edited copy"  # set by public.staff_replace_job
# Teacher approval (machines.require_approval): approval only *allows* a job to be started here.
NEEDS_APPROVAL = ("Needs teacher approval: a teacher must approve this job (on the website, or "
                  "here with the teacher PIN) before it can be cut")
NO_APPROVAL_PIN = ("Approving at the laser needs a teacher PIN, and none is set (firmware_pin in "
                   "profile.local.json). A teacher can approve it on the website instead.")
PIN_MAX_FAILURES = 5  # wrong firmware PINs allowed per PIN_WINDOW seconds
PIN_WINDOW = 300.0
RESTORE_VERSION = "18.07"
# Limit-switch lights on the kiosk. Home is X1/Y1: the firmware homes toward -X then -Y,
# the back-left corner (y grows toward the front of the bed).
SWITCH_LABELS = {"x1": "left X1", "x2": "right X2", "y1": "back Y1", "y2": "front Y2"}

log = logging.getLogger(__name__)

# Firmware interlocks (door/lid and chiller): the firmware forces the beam off while either
# is open/off but keeps moving through the job. The agent pauses and tells people why.
INTERLOCK_LOG = {"door": "lid open", "chiller": "chiller off"}


def interlocks(st: MachineStatus) -> frozenset[str]:
    """The interlocks that are open right now: "door" and/or "chiller"."""
    return frozenset(k for k, on in (("door", st.door_open), ("chiller", st.chiller_off)) if on)


def _sentence(keys: frozenset[str], texts: dict[str, str]) -> str:
    text = " and ".join(t for k, t in texts.items() if k in keys)
    return text[:1].upper() + text[1:]


def _what_happened(keys: frozenset[str]) -> str:
    """"The lid was opened" / "The chiller turned off" / both."""
    return _sentence(keys, {"door": "the lid was opened", "chiller": "the chiller turned off"})


def _how_to_fix(keys: frozenset[str]) -> str:
    return _sentence(keys, {"door": "close the lid", "chiller": "turn the chiller back on (ask "
                                                                "a teacher if it won't start)"})


def _all_clear(keys: frozenset[str]) -> str:
    return _sentence(keys, {"door": "the lid is closed", "chiller": "the chiller is back on"})


class AgentError(Exception):
    """An operator action was refused; the message is shown on the kiosk."""


class _InitAborted(Exception):
    """Stop was pressed during Initialize bed."""


@dataclass
class LoadedJob:
    id: str
    compiled: CompiledJob
    summary: dict[str, Any]
    job: dict[str, Any] = field(default_factory=dict)  # the greenhill-job as compiled (maybe shifted)
    original: dict[str, Any] = field(default_factory=dict)  # as received, to refit after Initialize bed
    traced: bool = False  # a Trace boundary finished since it was loaded (or last refit)
    needs_approval: bool = False  # approval was taken back (or switched on) after loading

    @property
    def needs_trace(self) -> bool:
        """Moved to fit the bed: the student must check it is still on the material."""
        return bool(self.summary.get("fit_warning")) and not self.traced

    @property
    def too_big(self) -> str | None:
        return self.summary.get("too_big")


@dataclass
class AgentState:
    loaded: LoadedJob | None = None
    run_state: str = "idle"  # idle | running | paused
    message: str = ""  # last notable event, shown on the kiosk
    message_is_error: bool = False
    message_is_warning: bool = False
    failed_loads: dict[str, str] = field(default_factory=dict)  # job id -> reason
    # interlocks seen while the job's moves were executing (so the beam was forced off)
    interrupted: frozenset[str] = frozenset()
    resumed_since: bool = True  # someone pressed Resume (all clear) after the last interruption
    interlock_paused: bool = False  # paused by the agent because of an interlock
    interlock_shown: frozenset[str] | None = None  # open interlocks the message describes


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
                 auto_load: bool = True, clock: Callable[[], float] = time.monotonic,
                 calibration: CalibrationStore | None = None, init_poll: float = 0.05,
                 publish_bed_size: bool = True, firmware: FirmwareStore | None = None,
                 firmware_runner: Runner | None = None,
                 firmware_reconnect_timeout: float = 30.0,
                 kiosk_browser: KioskBrowser | None = None,
                 recover_abandoned: bool = True) -> None:
        self.machine = machine
        # put jobs a previous run left loaded/running back in the queue, once, at the first
        # queue refresh (False for --simulate: it shares the live queue with the laser PC)
        self._recover_pending = recover_abandoned
        # False for --simulate: a simulated bed must never become the live site's bed size
        self.publish_bed_size = publish_bed_size
        self.source = source
        self.profile = profile
        self.auto_load = auto_load
        self._clock = clock
        # no store given: in memory only, so tests never touch agent/calibration.local.json
        self.calibration = calibration if calibration is not None else CalibrationStore(None)
        self._init_poll = init_poll
        # head moves that aren't jobs: "home", "recover", "trace", "calibrate" (or None)
        self._activity: str | None = None
        self._activity_job: str | None = None  # loaded job a trace was for
        self._recover_names = ""
        self._homed = False  # the firmware forgets its position on every (re)connect
        self._was_connected = False
        self._seen_clean = False  # saw a full status frame with no limit pressed since connect
        self._limit_active = False  # a limit flag is up and has been dealt with
        self._last_motion: str | None = None  # "job" or "manual": what was moving last
        self._abort_init = threading.Event()
        self._bed_thread: threading.Thread | None = None
        self._init_error: str | None = None  # shown big and red until the next Initialize bed
        self._init_canceled = False
        self.kiosk_browser = kiosk_browser or KioskBrowser(
            AGENT_DIR / self.profile.kiosk.browser_profile_dir
            if not Path(self.profile.kiosk.browser_profile_dir).is_absolute()
            else Path(self.profile.kiosk.browser_profile_dir))
        # firmware update (kiosk, teacher PIN)
        self.firmware_error: str | None = None
        if firmware is None:
            try:
                firmware = FirmwareStore()
            except FirmwareError as e:  # updates unavailable, everything else works
                self.firmware_error = str(e)
        self.firmware = firmware
        self._fw_runner: Runner = firmware_runner or subprocess_runner
        self._fw_reconnect_timeout = firmware_reconnect_timeout
        self._fw_log: list[str] = []
        self._fw_result: dict[str, Any] | None = None
        self._pin_failures: list[float] = []
        self._fw_thread: threading.Thread | None = None
        self.lock = threading.RLock()
        self.state = AgentState()
        self._queue_cache: list[dict[str, Any]] = []
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._last_progress_report = 0.0
        self._last_reconnect = float("-inf")
        # held by whoever opens/closes the port outside self.lock (reconnect, reset, firmware)
        self._connect_lock = threading.Lock()
        self._head_target: tuple[float, float] | None = None  # last jog/move sent, while moving
        self._requeue_pending = False  # a stopped job went back: refresh the queue soon
        self._publish_pending = False  # send the machine status to the web app soon
        # the lid/chiller banner on the kiosk ({"message", "kind", "active"}), kept after the
        # job ends so the person at the laser sees it; cleared by the next Start or a Stop
        self._safety: dict[str, Any] | None = None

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
                if self._publish_pending and not self._requeue_pending:
                    self._publish_pending = False  # e.g. why the job paused, for the website
                    self._quietly(self.source.heartbeat, self.snapshot())
                if self._requeue_pending or now - last_poll >= self.profile.job_source.poll_seconds:
                    self._requeue_pending = self._publish_pending = False
                    self.refresh_queue()
                    self._quietly(self.source.heartbeat, self.snapshot())
                    last_poll = now
            except Exception:  # keep the agent alive; the kiosk shows the message
                log.exception("agent loop error")
            self._stop_event.wait(0.2)

    def tick(self) -> None:
        """Watch the running job and head moves, handle limit hits, reconnect the machine.

        The slow parts (opening the port resets the board and waits for it; web calls can
        take seconds on a bad network) run after the lock is released, so the kiosk, and its
        Stop button, never wait on them."""
        reconnect = False
        report: Callable[[], None] | None = None
        with self.lock:
            st = self.machine.status()
            if st.connected != self._was_connected:
                self._was_connected = st.connected
                log.info("machine %s (port %s)", "connected" if st.connected else "disconnected",
                         self.machine.port or self.profile.serial_port or "auto")
                self._homed = self._seen_clean = self._limit_active = False
                if self._activity in ("home", "recover", "trace"):
                    self._activity = None
            # the bed-init and firmware threads handle the machine themselves (a firmware
            # update has the port closed on purpose: never reconnect under avrdude)
            own_thread = self._activity in ("calibrate", "firmware", "reset")
            reconnect = not st.connected and self.state.run_state == "idle" and not own_thread
            if self.state.run_state in ("running", "paused"):
                report = self._watch_running(st)
            elif not own_thread:
                self._watch_activity(st)
                self._watch_limits(st)
        if reconnect:
            self._try_reconnect()
        if report is not None:
            report()

    def _say(self, msg: str, kind: str = "info") -> None:
        self.state.message = msg
        self.state.message_is_error = kind == "error"
        self.state.message_is_warning = kind == "warning"

    def _watch_activity(self, st: MachineStatus) -> None:
        act = self._activity
        if act not in ("home", "recover", "trace") or not self.machine.job_finished():
            return
        self._activity = None
        if act == "trace":
            loaded = self.state.loaded
            if not st.stops and loaded is not None and loaded.id == self._activity_job:
                loaded.traced = True
                self._say("Traced the outline. Check your material is under all of it, then press START.")
            return  # a limit hit on the way is handled by _watch_limits
        limits = st.stops & LIMIT_STOP_KEYS
        if limits:
            # homing ran but a switch is still reported: don't loop on automatic recovery
            self._limit_active = True
            self._say(f"Still on {limit_names(limits)} after trying to get off it. Check the "
                      "switch, then press Home.", "error")
            return
        if st.stops:
            reasons = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
            self._say(f"Homing stopped: {reasons}", "error")
            return
        how = self.machine.last_recovery if act == "recover" else "homing"
        if how == "homing":
            self._homed = True
        if act == "recover":
            where = "moved back off the switch" if how == "backoff" else "went home to get off the switch"
            self._say(f"Hit {self._recover_names}. The head {where} and the machine is ready "
                      "again. You can carry on.", "warning")
        else:
            self._say("Homed. The machine is ready.")

    def _watch_limits(self, st: MachineStatus) -> None:
        """A limit switch while idle or after a jog/move/trace: say which one, then recover
        automatically. After a job hit one, the job has failed and the kiosk offers Recover."""
        if not st.connected or self._activity is not None:
            return
        limits = st.stops & LIMIT_STOP_KEYS
        if not limits:
            self._limit_active = False
            if st.firmware_version is not None:  # a real status frame, not the post-connect blank
                self._seen_clean = True
            return
        if self._limit_active:
            return
        self._limit_active = True
        names = limit_names(limits)
        if not self._seen_clean:
            # pressed since power-on or connect: never move the head without someone asking
            self._say(f"The machine is sitting on {names}. Press Recover to get it off the "
                      "switch.", "warning")
        elif self._last_motion == "job":
            pass  # _watch_running already failed the job and said which switch
        else:
            self._start_recovery(limits)

    def _start_recovery(self, limits: frozenset[str]) -> None:
        self._recover_names = limit_names(limits)
        if not self.machine.recover_from_limit():
            self._say(f"Hit {self._recover_names}, and the machine is not answering.", "error")
            return
        self._activity = "recover"
        how = ("moving the head back off the switch" if self.machine.last_recovery == "backoff"
               else "sending the head home to get off the switch")
        self._say(f"Hit {self._recover_names}. Clearing the stop and {how}...", "warning")

    def _try_reconnect(self) -> None:
        """Called without self.lock. _connect_lock keeps it off a reset or firmware update
        that has the port."""
        now = self._clock()
        if now - self._last_reconnect < 5.0:
            return
        self._last_reconnect = now
        if not self._connect_lock.acquire(blocking=False):
            return
        try:
            if self._activity in ("firmware", "reset") or self.machine.status().connected:
                return
            self.machine.connect()
            log.info("machine connected")
        except Exception as e:
            log.debug("machine connect failed: %s", e)
        finally:
            self._connect_lock.release()

    def _watch_running(self, st) -> Callable[[], None] | None:
        """Returns the once-a-second web check/progress report, to run after the lock."""
        loaded = self.state.loaded
        assert loaded is not None
        if not st.connected:
            why = self.machine.last_disconnect
            self._finish_failed("Lost connection to the machine" + (f": {why}" if why else ""))
            return None
        report = self._watch_interlocks(st)
        if self.machine.job_finished():
            limits = st.stops & LIMIT_STOP_KEYS
            if limits:
                self._finish_failed(f"Hit {limit_names(limits)}, so the job was stopped. Press "
                                    "Recover to get the head off the switch.")
                self._limit_active = True  # no automatic recovery after a job: one tap instead
            elif st.stops:
                reason = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
                self._finish_failed(f"Machine stopped: {reason}")
            elif self.state.interrupted and not self.state.resumed_since:
                # Backstop: the lid/chiller cut the beam and nobody resumed after it (the pause
                # came too late, or the rest ran out of the controller's buffer). Never "done".
                what = _what_happened(self.state.interrupted)
                self._finish_failed(f"{what} during the cut, so part of it may not be cut. "
                                    "Check the piece.")
                self._safety = {"message": self.state.message, "kind": "error", "active": False}
                self._publish_pending = True
            else:
                job_name = loaded.compiled.name
                interrupted = self.state.interrupted
                log.info("job finished: %s %r%s", loaded.id, job_name,
                         " (interrupted: %s; resumed at the kiosk)" % ", ".join(
                             INTERLOCK_LOG[k] for k in sorted(interrupted)) if interrupted else "")
                self._quietly(self.source.mark_done, loaded.id)
                if interrupted:
                    # a person resumed after the interruption, so the rest was cut; only the
                    # stretch the controller ran with the beam off is missing
                    msg = (f'Finished "{job_name}", but {_what_happened(interrupted).lower()} '
                           "during the cut, so a short stretch may not be cut. Check the piece.")
                    self.state = AgentState(message=msg, message_is_warning=True,
                                            failed_loads=self.state.failed_loads)
                    self._safety = {"message": msg, "kind": "warning", "active": False}
                    self._publish_pending = True
                else:
                    self.state = AgentState(message=f'Finished "{job_name}"',
                                            failed_loads=self.state.failed_loads)
            return None
        if report is not None:
            return report
        now = self._clock()
        if now - self._last_progress_report >= 1.0:
            self._last_progress_report = now
            job_id, run_state, progress = loaded.id, self.state.run_state, st.progress
            msg = self.state.message if self.state.interlock_paused else ""
            return lambda: self._report_running(job_id, run_state, progress, msg)
        return None

    def _watch_interlocks(self, st: MachineStatus) -> Callable[[], None] | None:
        """The lid opened or the chiller went off during a job: the firmware has turned the
        beam off but keeps moving. Pause at once (only a person may resume, at the kiosk) and
        remember it, so the job is never reported done as if nothing happened. Returns an
        immediate web report when the paused message changes."""
        loaded = self.state.loaded
        assert loaded is not None
        flags = interlocks(st)
        # A pause only holds back unsent bytes: until the controller reports idle it is still
        # running buffered moves. A lid opened after that (to look at the piece while paused)
        # doesn't interrupt anything.
        executing = self.state.run_state == "running" or st.fw_idle is not True
        if flags and executing and (self.state.resumed_since or flags - self.state.interrupted):
            self.state.interrupted |= flags
            self.state.resumed_since = False
            log.warning("%s during job %s %r (%.0f%% sent): the firmware turned the laser off",
                        " and ".join(INTERLOCK_LOG[k] for k in sorted(flags)), loaded.id,
                        loaded.compiled.name, st.progress * 100)
        if flags and executing:
            if self.state.run_state == "running":
                self.machine.pause()
                self.state.run_state = "paused"
                log.warning("job %s paused automatically; waiting for Resume or Stop at the "
                            "kiosk", loaded.id)
            self.state.interlock_paused = True  # also when paused by hand but still draining
        if not (self.state.interlock_paused and self.state.run_state == "paused"):
            return None
        if flags == self.state.interlock_shown:
            return None
        self.state.interlock_shown = flags
        what = _what_happened(self.state.interrupted)
        if flags:
            msg = (f"{what} during the cut, so the laser turned off and the job is paused. "
                   f"{_how_to_fix(flags)}, then press Resume to carry on, or Stop. A short "
                   "stretch may not be cut.")
        else:
            msg = (f"{what} during the cut, so the job is paused. "
                   f"{_all_clear(self.state.interrupted)} now: press Resume to carry on, or "
                   "Stop. A short stretch may not be cut.")
        kind = "error" if flags else "warning"
        self._say(msg, kind)
        self._safety = {"message": msg, "kind": kind, "active": True}
        self._publish_pending = True
        job_id, progress = loaded.id, st.progress
        self._last_progress_report = self._clock()
        return lambda: self._quietly(self.source.report_progress, job_id, "paused", progress, msg)

    def _report_running(self, job_id: str, run_state: str, progress: float,
                        message: str = "") -> None:
        """Web check + progress for the running job, without self.lock held. The job may have
        ended meanwhile (Stop on the kiosk): then the flags are ignored, and the progress
        update can't touch it (it only changes loaded/running/paused jobs)."""
        flags = self._remote_flags(job_id)
        if flags.canceled or flags.stop_requested:
            with self.lock:
                loaded = self.state.loaded
                if loaded is None or loaded.id != job_id or self.state.run_state not in ("running", "paused"):
                    return
                if flags.canceled:  # deleted or canceled from the web while cutting
                    self.machine.stop()
                    self._finish_failed("Canceled from the web app")
                else:
                    self._finish_stopped("Stopped from the web app", progress)
            return
        self._quietly(self.source.report_progress, job_id, run_state, progress, message)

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
        log.warning("job stopped: %s: %s", loaded.id if loaded else "-", reason)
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
        self._safety = None
        self._requeue_pending = True

    def _finish_failed(self, reason: str) -> None:
        loaded = self.state.loaded
        log.error("job failed: %s: %s", loaded.id if loaded else "-", reason)
        if loaded is not None:
            self._quietly(self.source.mark_failed, loaded.id, reason)
        self.state = AgentState(message=reason, message_is_error=True,
                                failed_loads=self.state.failed_loads)
        self._safety = None  # a banner saying "paused, press Resume" would now be wrong

    # ------------------------------------------------------------------ queue

    def refresh_queue(self) -> None:
        if self._recover_pending:
            try:
                ids = self.source.recover_abandoned()
                self._recover_pending = False
                if ids:
                    log.warning("put %d job(s) left loaded or running by the last run back in "
                                "the queue: %s", len(ids), ", ".join(ids))
            except Exception as e:  # offline at start: try again on the next refresh
                log.error("checking for jobs left loaded by the last run failed: %s", e)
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
                 "error": self.state.failed_loads.get(q.id), "needs_approval": q.needs_approval}
                for q in queued
            ]
            for q in self._queue_cache:
                q["edit_url"] = self.edit_url(q["id"])
            loaded = self.state.loaded
            flags = self._remote_flags(loaded.id) if loaded is not None and \
                self.state.run_state == "idle" else RemoteFlags()
            if loaded is not None and flags.canceled:
                # canceled (or replaced by an edited copy) from the web while waiting at the
                # kiosk: drop it so nobody starts it
                self.state.loaded = None
                if flags.note == REPLACED_NOTE:
                    self._say(f'"{loaded.compiled.name}" was replaced by an edited copy')
                else:
                    self._say(f'"{loaded.compiled.name}" was canceled from the web app')
            elif loaded is not None and flags.needs_approval:
                # approval taken back (or switched on) while it waited here: back in line
                self._quietly(self.source.release, loaded.id)
                self.state.loaded = None
                self._say(f'"{loaded.compiled.name}" needs a teacher\'s approval before it can be cut',
                          "warning")
            if self.auto_load and self.state.loaded is None and self.state.run_state == "idle":
                for q in queued:
                    if q.id not in self.state.failed_loads and not q.needs_approval:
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
            if self._approval_needed(job_id):
                raise AgentError(NEEDS_APPROVAL)
            if self.state.loaded is not None:
                self.unload()
            try:
                job = self.source.claim(job_id)
            except JobSourceError as e:
                self.state.failed_loads[job_id] = str(e)
                raise AgentError(str(e)) from e
            try:
                loaded = self._prepare(job_id, job)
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
            entry = self._queue_entry(job_id)
            # who sent it, so the person at the laser knows whose material to put in
            loaded.summary["submitted_by"] = entry.get("submitted_by")
            loaded.summary["note"] = entry.get("note")
            self.state.loaded = loaded
            self._queue_cache = [q for q in self._queue_cache if q["id"] != job_id]
            name = loaded.compiled.name
            log.info("job loaded: %s %r%s%s", job_id, name,
                     f" (moved by {loaded.summary['shift']})" if loaded.summary.get("shift") else "",
                     " (too big)" if loaded.too_big else "")
            if loaded.too_big:
                self._say(f'Loaded "{name}", but it is too big for the bed.', "error")
            elif loaded.summary.get("fit_warning"):
                self._say(f'Loaded "{name}". It was moved to fit the bed: press Trace boundary '
                          "before START.", "warning")
            else:
                self._say(f'Loaded "{name}"')
            self.source.report_progress(job_id, "loaded", 0.0)

    def _approval_needed(self, job_id: str) -> bool:
        """Ask the queue now (the cached tile may be a poll old: a teacher may just have
        approved it on the website); if the queue can't be reached, trust the cached tile."""
        try:
            return self.source.remote_flags(job_id).needs_approval
        except JobSourceError:
            entry = next((q for q in self._queue_cache if q["id"] == job_id), {})
            return bool(entry.get("needs_approval"))

    def _queue_entry(self, job_id: str) -> dict[str, Any]:
        """The queue tile for a job (fetching the queue if it's new, e.g. back from the editor)."""
        entry = next((q for q in self._queue_cache if q["id"] == job_id), None)
        if entry is None:
            try:
                q = next((q for q in self.source.list_queued() if q.id == job_id), None)
            except Exception:  # the claim already succeeded; the tile is only cosmetic
                q = None
            entry = {"submitted_by": q.submitted_by, "note": q.note} if q else {}
        return entry

    def _prepare(self, job_id: str, raw: dict[str, Any]) -> LoadedJob:
        """Fit check + compile against the effective bed. Raises JobValidationError."""
        w, h = self.bed_size()
        fit = fit_to_bed(raw, w, h)
        job, profile = fit.job, self._bed_profile()
        if fit.too_big:
            # compile anyway (for the preview and summary) on a bed big enough to hold it;
            # Start stays blocked
            b = job_bounds(job)
            assert b is not None
            dx, dy = -min(b[0], 0.0), -min(b[1], 0.0)
            if dx or dy:
                job = shift_job(job, dx, dy)
            profile = self._bed_profile(max(w, b[2] + dx), max(h, b[3] + dy))
        compiled = compile_job(job, profile)
        summary = summarize(compiled)
        summary["fit_warning"] = fit.warning
        summary["too_big"] = fit.too_big
        summary["shift"] = [round(fit.dx, 3), round(fit.dy, 3)] if fit.moved else None
        summary["edit_url"] = self.edit_url(job_id)
        return LoadedJob(job_id, compiled, summary, job, raw)

    def _refit_loaded(self) -> None:
        """The bed changed (Initialize bed): fit and compile the loaded job again."""
        loaded = self.state.loaded
        if loaded is None or self.state.run_state != "idle":
            return
        try:
            new = self._prepare(loaded.id, loaded.original)
        except JobValidationError as e:
            self._say(f"After measuring the bed, the loaded job no longer fits: {e}", "error")
            return
        for k in ("submitted_by", "note"):
            new.summary[k] = loaded.summary.get(k)
        new.traced = loaded.traced and new.summary["shift"] == loaded.summary.get("shift")
        self.state.loaded = new

    # ------------------------------------------------------------------ bed

    def bed_size(self) -> tuple[float, float]:
        """The effective bed: measured by Initialize bed, else the profile's."""
        cal = self.calibration.current
        if cal is not None:
            return cal.width_mm, cal.height_mm
        return self.profile.bed_width, self.profile.bed_height

    def _bed_profile(self, w: float | None = None, h: float | None = None) -> MachineProfile:
        bw, bh = self.bed_size()
        return dataclasses.replace(self.profile, bed_width=w or bw, bed_height=h or bh)

    def edit_url(self, job_id: str) -> str | None:
        """The editor page the kiosk's Edit tab frames (web app queue only; folder jobs have
        no editor). It gets its session from editor_session(), not a sign-in page."""
        if not self.source.can_edit(job_id):
            return None
        return f"{self.profile.web_url.rstrip('/')}/kiosk-edit?job={quote(job_id, safe='')}"

    def editor_session(self) -> dict[str, Any]:
        """Sign the Edit tab's editor in as the laser PC (kiosk only; the tokens go to the
        framed editor page, never into the log)."""
        if not self.source.supports_editing:
            raise AgentError("Jobs from this queue can't be edited")
        try:
            return self.source.editor_session()
        except JobSourceError as e:
            raise AgentError(str(e)) from e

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
        return bed_svg(loaded.job, *self.bed_size())

    # ------------------------------------------------------------------ operator actions

    def start_blockers(self) -> list[str]:
        with self.lock:
            why = []
            loaded = self.state.loaded
            if loaded is None:
                why.append("No job loaded")
            elif loaded.too_big:
                why.append(loaded.too_big)
            elif loaded.needs_approval:
                why.append(NEEDS_APPROVAL)
            elif loaded.needs_trace:
                why.append("This job was moved to fit the bed. Press Trace boundary to check it "
                           "is still on your material.")
            if self.state.run_state != "idle":
                why.append("A job is already running")
            why.extend(self._activity_blockers())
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
            self._last_motion = "job"
            flags = self._remote_flags(loaded.id)
            if flags.canceled:
                self.state.loaded = None
                raise AgentError(f'"{loaded.compiled.name}" was canceled from the web app')
            if flags.needs_approval:  # taken back on the website since the last poll
                loaded.needs_approval = True
                raise AgentError("Cannot start: " + NEEDS_APPROVAL)
            self.machine.run(loaded.compiled.ops)
            log.info("job started: %s %r", loaded.id, loaded.compiled.name)
            self._safety = None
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
            if self._activity is not None:
                raise AgentError(self._activity_blockers()[0])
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
            # soft limits: the effective bed keeps the head off the far switches
            bw, bh = self.bed_size()
            x = round(min(max(float(x), 0.0), bw), 2)
            y = round(min(max(float(y), 0.0), bh), 2)
            self._last_motion = "manual"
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

    def resume_blockers(self) -> list[str]:
        """Why Resume is refused right now. Never resume into an open interlock: the
        firmware would run the rest with the beam off."""
        with self.lock:
            if self.state.run_state != "paused":
                return []
            st = self.machine.status()
            why: list[str] = []
            if not st.connected:
                why.append("Machine not connected")
            if st.door_open:
                why.append("The lid is open. Close it, then press Resume.")
            if st.chiller_off:
                why.append("The chiller is off. Turn it back on, then press Resume.")
            return why

    def resume(self) -> None:
        """Kiosk only. The agent never resumes on its own, even when the lid closes."""
        with self.lock:
            if self.state.run_state != "paused":
                raise AgentError("Not paused")
            why = self.resume_blockers()
            if why:
                raise AgentError(" ".join(why))
            self.machine.unpause()
            self.state.run_state = "running"
            loaded = self.state.loaded
            if self.state.interrupted and loaded is not None:
                log.info("job %s resumed at the kiosk after %s", loaded.id,
                         " and ".join(INTERLOCK_LOG[k] for k in sorted(self.state.interrupted)))
                self.state.resumed_since = True
                self.state.interlock_paused = False
                self.state.interlock_shown = None
                self._safety = None
                self._say(f'Running "{loaded.compiled.name}" again. '
                          f"{_what_happened(self.state.interrupted)} earlier, so check the piece "
                          "when it finishes.", "warning")
                self._publish_pending = True

    def stop(self) -> None:
        """Stop is always allowed. A stopped job goes back to the queue."""
        with self.lock:
            if self._activity == "calibrate":
                self._abort_init.set()  # the bed-init thread reports it
            elif self._activity is not None:
                self._activity = None
            if self.state.run_state in ("running", "paused"):
                reason = "Stopped at the laser"
                if self.state.interrupted:
                    reason += f" after {_what_happened(self.state.interrupted).lower()}"
                self._finish_stopped(reason, self.machine.status().progress)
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

    def approve(self, job_id: str, pin: str) -> None:
        """Kiosk "Approve": a teacher types the PIN here (checked locally, never logged), then
        the job is approved in the queue. It still only starts when someone presses Start."""
        with self.lock:
            if not self.profile.firmware_pin:
                raise AgentError(NO_APPROVAL_PIN)
            self._check_pin(pin)
        try:
            self.source.approve(job_id)
        except JobSourceError as e:
            raise AgentError(str(e)) from e
        self.refresh_queue()
        with self.lock:
            loaded = self.state.loaded
            if loaded is not None and loaded.id == job_id:
                loaded.needs_approval = False
            self._say("Job approved. Press START when the material is in place.")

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
            if self._activity == "calibrate":
                raise AgentError("Bed initialization is running")
            st = self.machine.status()
            if not st.connected:
                raise AgentError("Machine not connected")
            if not self.machine.home():
                raise AgentError("The machine is busy; wait for it to finish")
            self._activity = "home"
            self._homed = False
            self._last_motion = "manual"
            self._say("Homing...")

    def recover(self) -> None:
        """One-tap recovery after a limit switch (the Recover button)."""
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot recover while a job is running")
            if self._activity is not None:
                raise AgentError(self._activity_blockers()[0])
            st = self.machine.status()
            limits = st.stops & LIMIT_STOP_KEYS
            if not st.connected or not limits:
                raise AgentError("No limit switch is pressed")
            self._limit_active = True
            self._start_recovery(limits)

    def _activity_blockers(self) -> list[str]:
        return {"calibrate": ["Bed initialization is running"],
                "firmware": ["A firmware update is running"],
                "reset": ["The laser controller is restarting"],
                "home": ["The head is homing"],
                "recover": ["The head is getting off a limit switch"],
                "trace": ["The head is tracing the job's outline"]}.get(self._activity or "", [])

    # ------------------------------------------------------------------ trace boundary

    def trace_blockers(self) -> list[str]:
        with self.lock:
            why: list[str] = []
            loaded = self.state.loaded
            if loaded is None:
                why.append("No job loaded")
            elif not loaded.summary.get("laser_bounds"):
                why.append("This job has nothing to trace")
            elif loaded.too_big:
                why.append("This job is too big for the bed")
            if self.state.run_state != "idle":
                why.append("A job is running")
            why.extend(self._activity_blockers())
            st = self.machine.status()
            if not st.connected:
                why.append("Machine not connected")
            elif st.stops and not st.only_user_stop:
                why.append("Recover or home the machine first")
            elif not self._homed:
                why.append("Home the machine first so the outline is in the right place")
            elif st.paused:
                why.append("Machine is paused")
            return why

    def trace_boundary(self, clear_timeout: float = 3.0) -> None:
        """Move the head, laser off, around the loaded job's laser bounds at seek rate (like the
        old app's boundary button), so the student can see the material covers the cut."""
        with self.lock:
            why = self.trace_blockers()
            if why:
                raise AgentError("Cannot trace: " + "; ".join(why))
            if self.machine.status().only_user_stop:
                self._leave_user_stop(clear_timeout)
            loaded = self.state.loaded
            assert loaded is not None
            bw, bh = self.bed_size()
            x0, y0, x1, y1 = loaded.summary["laser_bounds"]
            x0, x1 = (round(min(max(v, 0.0), bw), 2) for v in (x0, x1))
            y0, y1 = (round(min(max(v, 0.0), bh), 2) for v in (y0, y1))
            path: list[Any] = [Absolute(), SetFeedrate(self.profile.seekrate)]
            for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)):
                path += [SetIntensity(0), Move(x, y)]  # explicit zero power on every move
            self.machine.run(path)
            self._activity, self._activity_job = "trace", loaded.id
            self._last_motion = "manual"
            self._say(f'Tracing the outline of "{loaded.compiled.name}" (laser off)...')

    # ------------------------------------------------------------------ initialize bed

    def initialize_bed(self) -> None:
        """Measure the travel to the X2 and Y2 switches (kiosk "Initialize bed").

        Home; then travel at seek rate to bed_init_fast_fraction of the configured bed and
        slow straight into a creep (one run, no stop in between) until the far switch trips,
        at most bed_init_overrun_mm past the bed edge, and read the position. With
        direction-aware limit firmware X and Y go together, diagonally (see
        _init_measure_both); otherwise one axis at a time with a homing cycle between (the
        only way off a pressed switch). Finally home. The travel minus bed_margin_mm becomes the effective bed. The lid may be
        open: the laser stays at 0 and the firmware only gates the laser on the lid. Runs in
        a background thread; Stop aborts it.
        """
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Cannot initialize the bed while a job is running")
            if self._activity is not None:
                raise AgentError(self._activity_blockers()[0])
            st = self.machine.status()
            if not st.connected:
                raise AgentError("Machine not connected")
            if st.paused:
                raise AgentError("Machine is paused")
            self._abort_init.clear()
            self._init_error = None
            self._init_canceled = False
            self._activity = "calibrate"
            self._last_motion = "manual"
            self._say("Initializing the bed: homing...")
            self._bed_thread = threading.Thread(target=self._bed_init_main, name="bed-init",
                                                daemon=True)
            self._bed_thread.start()

    def _init_msg(self, msg: str) -> None:
        with self.lock:
            self._say("Initializing the bed: " + msg)

    def _init_wait(self, timeout: float) -> MachineStatus:
        """Wait (without the agent lock) for the current machine command to finish."""
        deadline = self._clock() + timeout
        while True:
            if self._abort_init.is_set():
                raise _InitAborted()
            st = self.machine.status()
            if not st.connected:
                raise AgentError("Lost the connection to the machine during bed initialization")
            if self.machine.job_finished():
                return st
            if self._clock() > deadline:
                self.machine.stop()
                raise AgentError("Bed initialization timed out; check the machine, then Home")
            time.sleep(self._init_poll)

    def cancel_bed_init(self) -> None:
        """Abort bed initialization (Stop does the same)."""
        with self.lock:
            if self._activity != "calibrate":
                raise AgentError("Bed initialization isn't running")
            self._init_canceled = True
            self._abort_init.set()
        self.machine.stop()

    def _init_home(self, msg: str) -> None:
        self._init_msg(msg)
        log.info("bed init: homing")
        # a jog or move pressed just before Initialize may still be running: let it finish
        deadline = time.monotonic() + 30.0
        while not self.machine.home():
            if self._abort_init.wait(0.1):
                raise AgentError("Bed initialization was canceled")
            if time.monotonic() > deadline:
                raise AgentError("The machine is busy; try Initialize bed again")
        st = self._init_wait(180)
        if st.stops:
            reasons = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
            raise AgentError(f"Homing failed during bed initialization: {reasons}")

    def _init_creep_ops(self, fast: Move, far: Move) -> list[Any]:
        """Seek rate to `fast`, then creep toward `far` in the same run: the planner slows
        into the (straight-on) creep segment instead of stopping between them."""
        p = self.profile
        return [Absolute(), SetIntensity(0), SetFeedrate(p.seekrate), fast,
                SetFeedrate(p.seekrate * p.bed_init_creep_fraction), far]

    def _init_too_small(self, st: MachineStatus, limits: frozenset[str], axis: int,
                        fast_to: float) -> AgentError:
        """A switch tripped before the fast part was done: the bed is smaller than the
        settings. Get off the switch and say so; nothing is saved."""
        p = self.profile
        nominal = p.bed_width if axis == 0 else p.bed_height
        hit_at = st.pos[axis]
        self.machine.recover_from_limit()
        self._init_wait(180)
        return AgentError(
            f"Hit {limit_names(limits)} at {hit_at:.0f} mm, before {fast_to:.0f} mm "
            f"({p.bed_init_fast_fraction:.0%} of the {nominal:g} mm bed in the settings). "
            "The bed is smaller than the settings say, so nothing was saved. The head was "
            "moved off the switch; check bed_width/bed_height in the profile.")

    def _init_not_pressed(self, keys: list[str]) -> AgentError:
        names = " and ".join(k.upper() for k in keys)
        return AgentError(f"The carriage didn't press the {names} switch "
                          f"within {self.profile.bed_init_overrun_mm:g} mm past the bed edge in "
                          "the settings. Check where the switch sits and that the carriage "
                          "reaches it. Bed not initialized; press Home.")

    @staticmethod
    def _init_other_stop(st: MachineStatus) -> AgentError:
        reasons = ", ".join(STOP_MESSAGES.get(k, k) for k in sorted(st.stops))
        return AgentError(f"The machine stopped during bed initialization: {reasons}")

    def _init_measure(self, axis: int) -> float:
        """One axis from home (firmware without limit back-off): fast to 90 %, slow into
        the creep, and read the position where the far switch trips."""
        p = self.profile
        label = "XY"[axis]
        key = f"{label.lower()}2"
        side = "right-hand end" if axis == 0 else "front"
        nominal = p.bed_width if axis == 0 else p.bed_height  # the profile, not a calibration
        fast_to = round(nominal * p.bed_init_fast_fraction, 2)
        far = nominal + p.bed_init_overrun_mm
        creep = p.seekrate * p.bed_init_creep_fraction

        def at(v: float) -> Move:
            return Move(v, 0.0) if axis == 0 else Move(0.0, v)

        self._init_msg(f"moving toward the {side} of the bed...")
        log.info("bed init %s: fast move to %s=%.1f at %g mm/min", label, label.lower(), fast_to,
                 p.seekrate)
        log.info("bed init %s: creep to %s=%.1f at %g mm/min, looking for %s", label,
                 label.lower(), far, creep, key.upper())
        self.machine.run(self._init_creep_ops(at(fast_to), at(far)))
        st = self._init_wait(fast_to / p.seekrate * 60 + (far - fast_to) / creep * 60 + 60)
        if st.stops - LIMIT_STOP_KEYS:
            raise self._init_other_stop(st)
        limits = st.stops & LIMIT_STOP_KEYS
        if limits and st.pos[axis] < fast_to - 0.5:
            raise self._init_too_small(st, limits, axis, fast_to)
        if key in st.stops:
            log.info("bed init %s: %s tripped at %s=%.2f", label, key.upper(), label.lower(),
                     st.pos[axis])
            return float(st.pos[axis])
        if limits:
            raise self._init_other_stop(st)
        raise self._init_not_pressed([key])

    def _init_measure_both(self) -> tuple[float, float]:
        """Both axes at once (direction-aware limit firmware): from home, diagonally to 90 %
        of the bed, slowing into a creep toward the far corner. The first switch to trip
        stops the head; it steps back off that switch (keeping its position), then creeps
        the other axis alone until that switch trips too."""
        p = self.profile
        fast = (round(p.bed_width * p.bed_init_fast_fraction, 2),
                round(p.bed_height * p.bed_init_fast_fraction, 2))
        far = (p.bed_width + p.bed_init_overrun_mm, p.bed_height + p.bed_init_overrun_mm)
        creep = p.seekrate * p.bed_init_creep_fraction
        found: dict[str, float] = {}

        def record(st: MachineStatus) -> None:
            if st.stops - LIMIT_STOP_KEYS:
                raise self._init_other_stop(st)
            limits = st.stops & LIMIT_STOP_KEYS
            for axis, key in ((0, "x2"), (1, "y2")):
                if key in limits and key not in found and st.pos[axis] < fast[axis] - 0.5:
                    raise self._init_too_small(st, limits, axis, fast[axis])
            if limits - {"x2", "y2"}:
                raise self._init_other_stop(st)
            for axis, key in ((0, "x2"), (1, "y2")):
                if key in limits and key not in found:
                    found[key] = float(st.pos[axis])
                    log.info("bed init: %s tripped at %s=%.2f", key.upper(), "xy"[axis],
                             st.pos[axis])

        self._init_msg("moving diagonally toward the front right corner...")
        log.info("bed init XY: fast move to x=%.1f y=%.1f at %g mm/min", fast[0], fast[1],
                 p.seekrate)
        log.info("bed init XY: creep to x=%.1f y=%.1f at %g mm/min, looking for X2 and Y2",
                 far[0], far[1], creep)
        self.machine.run(self._init_creep_ops(Move(*fast), Move(*far)))
        secs = max(fast) / p.seekrate * 60 + max(far[0] - fast[0], far[1] - fast[1]) / creep * 60
        record(self._init_wait(secs + 60))
        if not found:
            raise self._init_not_pressed(["x2", "y2"])
        if len(found) == 1:
            first = next(iter(found))
            key, axis = ("y2", 1) if first == "x2" else ("x2", 0)
            self._init_msg(f"{first.upper()} found; creeping toward the {key.upper()} switch...")
            # step back off the first switch; direction-aware firmware keeps the position
            self.machine.recover_from_limit()
            self._init_wait(60)
            st = self.machine.status()
            if st.stops & LIMIT_STOP_KEYS:
                raise AgentError(f"Couldn't move off the {first.upper()} switch. Bed not "
                                 "initialized; press Home.")
            target = Move(far[0], st.pos[1]) if axis == 0 else Move(st.pos[0], far[1])
            log.info("bed init %s: creep to %s=%.1f at %g mm/min, looking for %s", "XY"[axis],
                     "xy"[axis], far[axis], creep, key.upper())
            self.machine.run([Absolute(), SetIntensity(0), SetFeedrate(creep), target])
            record(self._init_wait((far[axis] - st.pos[axis]) / creep * 60 + 60))
            if key not in found:
                raise self._init_not_pressed([key])
        return found["x2"], found["y2"]

    def _bed_init_main(self) -> None:
        try:
            self._init_home("homing...")
            if self.machine.limit_backoff_supported():
                tx, ty = self._init_measure_both()
            else:  # today's firmware can't move along a pressed switch: one axis at a time
                tx = self._init_measure(0)
                self._init_home(f"X2 switch at {tx:.1f} mm; clearing the stop and homing...")
                ty = self._init_measure(1)
            self._init_home(f"Switches at {tx:.1f} x {ty:.1f} mm; clearing the stop and "
                            "homing...")
            when = datetime.now(timezone.utc).replace(microsecond=0)
            cal = BedCalibration.from_measurement(tx, ty, when, self.profile.bed_margin_mm)
            log.info("bed init done: switches at %.2f x %.2f mm, bed %g x %g mm", tx, ty,
                     cal.width_mm, cal.height_mm)
            self.calibration.save(cal)
            if self.publish_bed_size:
                self._quietly(self.source.publish_bed_size, cal.width_mm, cal.height_mm, when)
            with self.lock:
                self._activity = None
                self._homed = True
                self._refit_loaded()
                self._say(f"Bed initialized: {cal.width_mm:g} x {cal.height_mm:g} mm usable "
                          f"(switches at {tx:.1f} x {ty:.1f} mm, {cal.margin_mm:g} mm kept clear).")
        except _InitAborted:
            log.warning("bed init %s by the operator", "canceled" if self._init_canceled else "stopped")
            with self.lock:
                self._activity = None
                what = "canceled" if self._init_canceled else "stopped"
                self._say(f"Bed initialization {what}. The bed size was not changed. Press Home "
                          "before carrying on.", "warning")
        except Exception as e:
            if not isinstance(e, AgentError):
                log.exception("bed initialization failed")
            else:
                log.error("bed init failed: %s", e)
            with self.lock:
                self._activity = None
                self._homed = False
                self._limit_active = True  # we handled any switch ourselves
                self._init_error = f"Bed initialization failed: {e}"
                self._say(self._init_error, "error")

    # ------------------------------------------------------------------ closing the screen

    def close_kiosk(self, delay: float = 0.5) -> int:
        """End the kiosk browser (its own Edge profile only). The agent keeps running and
        keeps taking jobs; refused while something is moving, so the on-screen Stop is never
        taken away mid-cut. Returns how many browser trees will be closed."""
        with self.lock:
            if self.state.run_state != "idle":
                raise AgentError("Stop or finish the job before closing the laser screen")
            if self._activity in ("calibrate", "firmware", "trace", "home", "recover"):
                raise AgentError("Wait for the head to finish before closing the laser screen")
        roots = self.kiosk_browser.find()
        if not roots:
            raise AgentError("This window wasn't opened by the Greenhill Laser icon, so it can't "
                             "be closed from here. Press Alt+F4 to close it.")
        # let the HTTP answer get back to the page before its window goes away
        threading.Timer(delay, self.kiosk_browser.kill, args=(roots,)).start()
        return len(roots)

    # ------------------------------------------------------------------ firmware update

    def firmware_blockers(self) -> list[str]:
        with self.lock:
            why: list[str] = []
            if not self.profile.firmware_pin:
                why.append("Ask a teacher to set firmware_pin to enable")
            if self.firmware is None:
                why.append(self.firmware_error or "No firmware files")
            if self.state.run_state != "idle":
                why.append("A job is running")
            why.extend(self._activity_blockers())
            st = self.machine.status()
            if st.connected and st.busy:
                why.append("The machine is busy")
            return list(dict.fromkeys(why))

    def _check_pin(self, pin: str) -> None:
        """Server-side PIN check with a rate limit (the page only collects the PIN)."""
        now = self._clock()
        self._pin_failures = [t for t in self._pin_failures if now - t < PIN_WINDOW]
        if len(self._pin_failures) >= PIN_MAX_FAILURES:
            wait = int(PIN_WINDOW - (now - self._pin_failures[0])) + 1
            raise AgentError(f"Too many wrong PINs. Try again in {wait} s.")
        expected = self.profile.firmware_pin or ""
        if not expected or not hmac.compare_digest(str(pin).encode(), expected.encode()):
            self._pin_failures.append(now)
            left = PIN_MAX_FAILURES - len(self._pin_failures)
            raise AgentError("Wrong PIN." + (f" {left} tries left." if left else
                                             " Too many wrong PINs; wait a few minutes."))
        self._pin_failures.clear()

    # ------------------------------------------------------------------ reset the controller

    def reset_controller(self) -> None:
        """Kiosk "Reset laser": restart the Driveboard's Arduino (the USB DTR line, the same
        reset the port gets on every connect) and reconnect. For a controller that stopped
        answering or keeps reporting a serial transmission error. A running job is stopped
        and fails; the head position is lost, so Home after."""
        with self.lock:
            if self._activity in ("calibrate", "firmware", "reset"):
                raise AgentError(self._activity_blockers()[0])
            if self.state.run_state in ("running", "paused"):
                try:
                    self.machine.stop()
                except Exception as e:  # it's being reset because it isn't answering
                    log.warning("stop before reset failed: %s", e)
                self._finish_failed("Stopped because the laser was reset from the kiosk. Check "
                                    "the material before running it again.")
            log.warning("kiosk: resetting the laser controller")
            self._activity = "reset"
            self._homed = False
            self._say("Restarting the laser controller...", "warning")
            threading.Thread(target=self._reset_main, name="reset", daemon=True).start()

    def _reset_main(self) -> None:
        error: Exception | None = None
        with self._connect_lock:
            try:
                self.machine.close()
            except Exception as e:  # a dead port is fine: connect opens it fresh
                log.warning("closing the port before the reset: %s", e)
            for attempt in range(3):
                try:
                    self.machine.connect()  # pulses DTR: the Arduino restarts
                    error = None
                    break
                except Exception as e:
                    error = e
                    log.warning("reset: connect attempt %d failed: %s", attempt + 1, e)
                    time.sleep(1.0)
        with self.lock:
            self._activity = None
            self._homed = False
            if error is None:
                log.info("laser controller reset and reconnected")
                self._say("The laser controller restarted. Press Home before cutting.", "warning")
            else:
                self._say(f"The laser controller didn't come back after the reset ({error}). Check "
                          "the laser is switched on and its USB cable is plugged in.", "error")

    def flash_firmware(self, version: str, pin: str) -> None:
        """Teacher-only: flash a shipped firmware version, then reconnect and verify it.

        Release the port, run avrdude (output streamed to the kiosk log), reconnect, and
        check the board reports the target version. Only when nothing is moving.
        """
        with self.lock:
            if not self.profile.firmware_pin:
                raise AgentError("Ask a teacher to set firmware_pin to enable firmware updates")
            self._check_pin(pin)
            why = [w for w in self.firmware_blockers()]
            if why:
                raise AgentError("Cannot update the firmware: " + "; ".join(why))
            assert self.firmware is not None
            port = self.machine.port or self.profile.serial_port
            try:
                cmd = self.firmware.command(version, port or "")  # verifies every checksum
            except FirmwareError as e:
                raise AgentError(str(e)) from e
            self._activity = "firmware"
            self._fw_log = []
            self._fw_result = None
            self._say(f"Updating the firmware to {version}... Don't turn off the laser.", "warning")
            self._fw_thread = threading.Thread(target=self._flash_main, args=(cmd, version),
                                               name="firmware", daemon=True)
            self._fw_thread.start()

    def _fw_line(self, line: str) -> None:
        with self.lock:
            self._fw_log.append(line)
            del self._fw_log[:-400]

    def _flash_main(self, cmd: list[str], version: str) -> None:
        with self._connect_lock:  # no automatic reconnect while avrdude has the port
            self._flash_port(cmd, version)

    def _flash_port(self, cmd: list[str], version: str) -> None:
        self._fw_line("Releasing the serial port...")
        try:
            self.machine.close()
        except Exception as e:  # a dead port is fine: avrdude opens it fresh
            self._fw_line(f"(closing the port: {e})")
        self._fw_line("$ " + " ".join(cmd))
        try:
            rc = self._fw_runner(cmd, self._fw_line)
        except Exception as e:
            self._fw_line(f"could not run avrdude: {e}")
            rc = -1
        self._fw_line(f"avrdude finished with exit code {rc}. Reconnecting...")
        fw = self._fw_reconnect()
        ok = rc == 0 and fw is not None and abs(float(fw) - float(version)) < 0.005
        restore = "" if version == RESTORE_VERSION else \
            f" To go back to the original firmware, use Restore {RESTORE_VERSION}."
        if ok:
            msg, kind = (f"Firmware {version} is installed and running. Home the machine before "
                         "carrying on."), "info"
        elif rc != 0:
            msg, kind = (f"Firmware update failed (avrdude exit code {rc}); see the log. The board "
                         "may need flashing again." + restore), "error"
        elif fw is None:
            msg, kind = ("The firmware was written but the board is not answering. Check the USB "
                         "cable and power, then try again." + restore), "error"
        else:
            msg, kind = (f"The board reports firmware {fw}, not {version}." + restore), "error"
        self._fw_line(msg)
        with self.lock:
            self._activity = None
            self._homed = False  # the board rebooted: position unknown
            self._fw_result = {"ok": ok, "version": version, "reported": fw, "exit_code": rc,
                               "suggest_restore": not ok and version != RESTORE_VERSION}
            self._refit_loaded()  # a loaded job stays loaded; recompile it to be safe
            self._say(msg, kind)

    def _fw_reconnect(self) -> str | None:
        """Reconnect after flashing (the Arduino reboots) and return the reported version."""
        deadline = self._clock() + self._fw_reconnect_timeout
        while self._clock() < deadline:
            try:
                self.machine.connect()
                break
            except Exception as e:
                self._fw_line(f"waiting for the board: {e}")
                time.sleep(min(1.0, max(0.0, deadline - self._clock())))
        else:
            return None
        while self._clock() < deadline:
            st = self.machine.status()
            if st.connected and st.firmware_version:
                self._fw_line(f"Board says firmware {st.firmware_version}.")
                return st.firmware_version
            time.sleep(0.05)
        return None

    def firmware_snapshot(self, st: MachineStatus) -> dict[str, Any]:
        return {
            "current": st.firmware_version,
            "variant": self.firmware.variant if self.firmware else None,
            "available": self.firmware.describe() if self.firmware else [],
            "pin_set": bool(self.profile.firmware_pin),
            "blockers": self.firmware_blockers(),
            "busy": self._activity == "firmware",
            "log": self._fw_log[-80:],
            "result": self._fw_result,
            "error": self.firmware_error,
        }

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
                "bed": list(self.bed_size()),
                "profile_bed": [self.profile.bed_width, self.profile.bed_height],
                "bed_calibration": cal.to_dict() if (cal := self.calibration.current) else None,
                "activity": self._activity,
                "homed": self._homed,
                "trace_blockers": self.trace_blockers(),
                "traced": bool(loaded and loaded.traced),
                "recover_available": self.state.run_state == "idle" and self._activity is None
                and st.connected and st.limit_hit,
                "message_is_warning": self.state.message_is_warning,
                "can_edit": self.source.supports_editing,
                "source_note": self.source.status_note(),  # e.g. shared drive not reachable
                "approval_pin_set": bool(self.profile.firmware_pin),
                "firmware": self.firmware_snapshot(st),
                # lit while the firmware reports the switch pressed (limit flags in every
                # status frame; after a limit stop the tripped one stays lit until cleared)
                "limit_switches": [{"key": k, "label": v,
                                    "pressed": st.connected and k in st.stops}
                                   for k, v in SWITCH_LABELS.items()],
                "bed_init": {"error": self._init_error},
                "resume_blockers": self.resume_blockers(),
                # the lid/chiller banner; "active" while the job is paused because of it
                "safety": dict(self._safety) if self._safety else None,
            }
