"""Driveboard serial driver: Python 3 port of SerialLoopClass + the API in driveboard.py.

Flow control (unchanged from the old app, must match the firmware):
- The firmware has a 256-byte rx ring buffer. We track how much of it we have
  filled (`firmbuf_used`) and only send a 16-byte chunk when more than 16 bytes are
  free. Every 16 bytes the firmware consumes, it sends CMD_CHUNK_PROCESSED and we
  credit 16 bytes back. A resume resets the firmware buffer, so we reset our count.
- Every byte is written twice (transmission check in the firmware rx interrupt).
- Status is requested every 0.5 s: a super status when ready, a short one when busy.
- Any stop/error flag in a status frame means the firmware is in stop mode and
  ignores input, so we drop everything not yet sent.

The loop runs in a background thread in production; tests call poll() directly
with a fake transport and clock so nothing depends on timing or a real port.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Sequence

from .. import ops as ops_mod
from ..machine import Machine, MachineStatus
from ..transport import Transport, TransportTimeout
from . import protocol as p
from .encoder import encode

log = logging.getLogger(__name__)

TX_CHUNK_SIZE = 16  # must match firmware RX_CHUNK_SIZE (serial.c)
RX_CHUNK_SIZE = 32  # how much we read per poll
FIRMBUF_SIZE = 256  # firmware RX_BUFFER_SIZE
STATUS_INTERVAL = 0.5  # seconds between status requests
POLL_INTERVAL = 0.004  # seconds between loop iterations (same as the old app)
# A job counts as finished after this many consecutive "ready" frames once all its
# bytes are sent. One frame can be stale (requested before the last chunk landed),
# so a single ready frame is not proof the firmware has run everything.
READY_FRAMES_TO_FINISH = 2

# Faults seen on the laser PC (a controller that resets or goes quiet, lost bytes on a noisy
# USB line) used to leave a cut hanging with the kiosk showing "Running". Each now ends in a
# disconnect with a reason, so the job fails with a message and the agent reconnects.
SILENCE_TIMEOUT = 5.0  # s without a byte from the controller (status is asked every 0.5 s)
WRITE_TIMEOUTS_TO_DISCONNECT = 3  # consecutive serial write timeouts (4 s each)
STALL_RESYNC_S = 1.0  # controller idle this long while we think its buffer is full: lost acks

# Limit back-off ("move off a pressed switch in place"). Today's firmware (VERSION 1807,
# reported as "18.07") stops on ANY pressed limit whatever the direction (stepper.c, the
# limit check in the step interrupt), so only the homing cycle can get off a switch. The
# planned firmware change makes the check direction-aware (X1 only stops -X motion, X2
# only +X, same for Y) and must raise VERSION to at least this value so the agent knows.
BACKOFF_MIN_FIRMWARE = 26.0
BACKOFF_STEP_MM = 1.0  # one small move away from the switch per status frame
BACKOFF_MAX_STEPS = 15
BACKOFF_FEED = 600.0  # mm/min, slow and gentle
# which way is "away" from each switch: (axis index, direction)
_AWAY = {"x1": (0, 1.0), "x2": (0, -1.0), "y1": (1, 1.0), "y2": (1, -1.0)}


class ConnectError(Exception):
    pass


class DriveboardMachine(Machine):
    def __init__(
        self,
        transport_factory: Callable[[], Transport],
        *,
        reset_on_connect: bool = True,
        hello_timeout: float = 2.0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        appver: str = "",
        status_interval: float = STATUS_INTERVAL,
        limit_backoff: bool | None = None,
        silence_timeout: float = SILENCE_TIMEOUT,
    ) -> None:
        self._factory = transport_factory
        self._status_interval = status_interval
        self._silence_timeout = silence_timeout
        self._last_rx = 0.0
        self._write_timeouts = 0
        self._stall_since: float | None = None
        # why the last connection ended (shown in the failed job's message); None if closed normally
        self.last_disconnect: str | None = None
        # None: decide from the firmware version (BACKOFF_MIN_FIRMWARE); True/False: force
        self._limit_backoff = limit_backoff
        self._backoff_keys: list[str] = []
        self._backoff_steps = 0
        self._backoff_skip = 0
        self._reset_on_connect = reset_on_connect
        self._hello_timeout = hello_timeout
        self._clock = clock
        self._sleep = sleep
        self._appver = appver

        self.device: Transport | None = None
        self.lock = threading.RLock()
        self._thread: threading.Thread | None = None
        self._stop_thread = False

        self.tx_buffer = bytearray()
        self.tx_pos = 0
        self.job_size = 0
        self.firmbuf_used = 0
        self._paused = False

        self.request_stop = False
        self.request_resume = False
        self.request_status = 2  # 0: none, 1: normal, 2: super
        self._last_status_request = float("-inf")

        self._parser = p.StatusParser()
        self._status = p.new_status(appver)

        self._logged_stops: set[str] = set()  # for the change detector in _log_changes
        self._logged_fw: str | None = None
        self._job_active = False
        self._job_kind = "job"  # "job" (run()), "homing" or "backoff" (recover_from_limit)
        self._last_recovery = "homing"
        self._tx_emptied = False
        self._ready_streak = 0

    # ------------------------------------------------------------------ lifecycle

    def connect(self, start_thread: bool = True) -> None:
        if self.device is not None:
            raise ConnectError("already connected, close first")
        try:
            dev = self._factory()
        except Exception as e:  # pyserial raises SerialException (an OSError)
            raise ConnectError(f"cannot open serial port: {e}") from e
        try:
            if self._reset_on_connect:
                # Toggle DTR to reset the Arduino, then clear its boot noise.
                dev.set_dtr(False)
                self._sleep(1.0)
                dev.reset_input_buffer()
                dev.set_dtr(True)
                dev.reset_output_buffer()
            start = self._clock()
            while True:
                if self._clock() - start > self._hello_timeout:
                    raise ConnectError("no 'hello' from controller (is the firmware loaded?)")
                if dev.read(1) == bytes((p.INFO_HELLO,)):
                    break
                self._sleep(0.001)
        except Exception:
            dev.close()
            raise
        log.info("connected on %s (controller says hello)", getattr(dev, "port", "?"))
        with self.lock:
            self.device = dev
            self._last_rx = self._clock()
            self._write_timeouts = 0
            self._stall_since = None
            self.last_disconnect = None
            self.firmbuf_used = 0
            self._status = p.new_status(self._appver)
            self._status["serial"] = True
            self._parser.reset()
            self.request_status = 2
        if start_thread:
            self._stop_thread = False
            self._thread = threading.Thread(target=self._run, name="driveboard-serial", daemon=True)
            self._thread.start()

    def close(self) -> None:
        self._stop_thread = True
        if self._thread is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout=2)
        self._thread = None
        with self.lock:
            if self.device is not None:
                log.info("closing the serial port %s", getattr(self.device, "port", "?"))
                self._logged_stops, self._logged_fw = set(), None
                try:
                    self.device.reset_output_buffer()
                    self.device.reset_input_buffer()
                    self.device.close()
                except Exception:  # already gone
                    pass
            self.device = None
            self._status["serial"] = False
            self._status["ready"] = False
            self._job_active = False

    def _run(self) -> None:
        while not self._stop_thread:
            self.poll()
            self._sleep(POLL_INTERVAL)

    def _disconnected(self, why: str) -> None:
        log.error("disconnected from %s: %s", getattr(self.device, "port", "?"), why)
        self.last_disconnect = why
        self._logged_stops, self._logged_fw = set(), None
        self._stop_thread = True
        self._status["serial"] = False
        self._status["ready"] = False
        self._job_active = False
        if self.device is not None:
            try:  # release the COM port so a reconnect can open it again
                self.device.close()
            except Exception:
                pass
        self.device = None

    # ------------------------------------------------------------------ the loop

    def poll(self) -> None:
        """One iteration of the serial loop: read, write, schedule status requests."""
        with self.lock:
            if self.device is None:
                return
            try:
                self._serial_read()
                if self.device is not None:
                    self._serial_write()
            except (OSError, ValueError) as e:
                self._disconnected(str(e))
                return
            except Exception as e:  # a bug must not leave a "connected" machine that never updates
                log.exception("serial loop error")
                self._disconnected(f"internal error in the serial loop: {e}")
                return
            if self.device is None:
                return
            now = self._clock()
            if now - self._last_rx > self._silence_timeout:
                self._disconnected(f"no reply from the controller for {now - self._last_rx:.0f} s "
                                   "(it may have frozen or lost power, or the USB cable is loose)")
                return
            if now - self._last_status_request > self._status_interval:
                self.request_status = 2 if self._status["ready"] else 1
                self._last_status_request = now

    def _serial_read(self) -> None:
        assert self.device is not None
        data = self.device.read(RX_CHUNK_SIZE)
        if not data:
            return
        self._last_rx = self._clock()
        ev = self._parser.feed(data, host_tx_pending=bool(self.tx_buffer))
        if ev.hello:
            # '~' is only sent at boot: the Arduino reset under us (power dip, electrical
            # noise, a loose USB cable). Its buffers and position are gone; start over.
            self._disconnected("the controller restarted by itself (power dip, electrical noise "
                               "or a loose USB cable?)")
            return
        for err in ev.errors:
            log.error("firmware stream: %s", err)
        self.firmbuf_used -= TX_CHUNK_SIZE * ev.chunks_processed
        if self.firmbuf_used < 0:
            log.error("firmware buffer tracking too low")
        if ev.stop_markers:
            self._on_stop_markers(ev.stop_markers)
        for frame, idle in zip(ev.frames, ev.frame_idle):
            # the firmware said it has nothing to execute (no moves, empty rx buffer): a
            # paused job's buffered moves have run out, so the head is really holding
            frame["fw_idle"] = idle
            self._on_frame(frame)
            self._check_stall(idle)

    def _check_stall(self, fw_idle: bool) -> None:
        """Each lost "chunk processed" byte (line noise) makes us count 16 bytes as still in
        the firmware's buffer, for good; enough of them and sending stops while the firmware
        sits idle. If it stays idle (empty buffer, no moves) while we hold back, resync."""
        pending = bool(self.tx_buffer) and self.tx_pos < len(self.tx_buffer)
        blocked = FIRMBUF_SIZE - self.firmbuf_used <= TX_CHUNK_SIZE
        if not (fw_idle and pending and blocked and not self._paused):
            self._stall_since = None
            return
        now = self._clock()
        if self._stall_since is None:
            self._stall_since = now
        elif now - self._stall_since >= STALL_RESYNC_S:
            log.warning("controller idle while %d bytes are counted in its buffer: "
                        "acknowledgements were lost (electrical noise?); resyncing",
                        self.firmbuf_used)
            self.firmbuf_used = 0
            self._stall_since = None

    def _on_stop_markers(self, markers: list[int]) -> None:
        quiet = {p.ERROR_SERIAL_STOP_REQUEST} | {
            b for b, k in p.STOP_KEYS.items() if k in p.LIMIT_STOP_KEYS}
        if any(m not in quiet for m in markers) and self.tx_buffer:
            recent = bytes(self.tx_buffer[max(0, self.tx_pos - 128):self.tx_pos])
            log.error("firmware stop %s; recent tx: %s",
                      [p.STOP_KEYS.get(m, m) for m in markers], p.describe_tx(recent))
        # stop mode housekeeping: the firmware ignores input until resumed
        self.tx_buffer = bytearray()
        self.tx_pos = 0
        self.job_size = 0
        self._paused = False
        # The job itself ends in _on_frame, with the frame that carries the flag, so callers
        # see job_finished() and that frame's status (e.g. the position at a limit trip)
        # together.
        assert self.device is not None
        self.device.reset_output_buffer()

    def _log_changes(self, frame: dict) -> None:
        """One log line per change, not per frame: limit switches pressed/released, stop
        codes set/cleared (with the head position), and the firmware version."""
        x, y = frame["pos"][0], frame["pos"][1]
        now = set(frame["stops"])
        for k in sorted(now - self._logged_stops):
            if k in p.LIMIT_STOP_KEYS:
                log.info("limit %s pressed at x=%.2f y=%.2f", k.upper(), x, y)
            else:
                log.warning("firmware stop: %s at x=%.2f y=%.2f", p.STOP_MESSAGES.get(k, k), x, y)
        for k in sorted(self._logged_stops - now):
            if k in p.LIMIT_STOP_KEYS:
                log.info("limit %s released at x=%.2f y=%.2f", k.upper(), x, y)
            else:
                log.info("firmware stop cleared: %s", p.STOP_MESSAGES.get(k, k))
        self._logged_stops = now
        fw = frame.get("firmver")
        if fw and fw != self._logged_fw:
            self._logged_fw = fw
            log.info("firmware %s on %s", fw, getattr(self.device, "port", "?"))

    def _on_frame(self, frame: dict) -> None:
        frame["paused"] = self._paused
        frame["serial"] = self.device is not None
        frame["appver"] = self._appver
        frame["progress"] = 1.0 if self.job_size == 0 else round(self.tx_pos / self.job_size, 3)
        self._log_changes(frame)
        self._status = frame
        if not self._job_active:
            return
        stops = set(frame["stops"])
        if self._job_kind == "backoff":
            self._backoff_frame(frame, stops)
            return
        if self._job_kind == "homing":
            # The homing cycle drives into the X1/Y1 switches on purpose (and backs off a
            # pressed X2/Y2 first), so limit flags come and go while it runs. Only another
            # error ends it early.
            if stops - p.LIMIT_STOP_KEYS:
                self._job_active = False
            elif stops or not frame["ready"]:
                self._ready_streak = 0
            else:
                self._ready_streak += 1
                if self._ready_streak >= READY_FRAMES_TO_FINISH:
                    self._job_active = False
        elif stops:
            self._job_active = False
        elif self._tx_emptied:
            if frame["ready"]:
                self._ready_streak += 1
                if self._ready_streak >= READY_FRAMES_TO_FINISH:
                    self._job_active = False
            else:
                self._ready_streak = 0

    def _serial_write(self) -> None:
        # super commands are handled in the firmware rx interrupt, send any time
        if self.request_status == 1:
            self._send_char(p.CMD_STATUS)
            self.request_status = 0
        elif self.request_status == 2:
            self._send_char(p.CMD_SUPERSTATUS)
            self.request_status = 0

        if self.request_stop:
            self._send_char(p.CMD_STOP)
            self.request_stop = False

        if self.request_resume:
            self._send_char(p.CMD_RESUME)
            self.firmbuf_used = 0  # a resume resets the firmware's rx buffer
            self.request_resume = False
            self._status = p.new_status(self._appver)
            self._status["serial"] = True
            self.request_status = 2

        # send one buffer chunk
        if self.tx_buffer and len(self.tx_buffer) > self.tx_pos:
            if not self._paused and (FIRMBUF_SIZE - self.firmbuf_used) > TX_CHUNK_SIZE:
                chunk = bytes(self.tx_buffer[self.tx_pos:self.tx_pos + TX_CHUNK_SIZE])
                assert self.device is not None
                t0 = self._clock()
                try:
                    sent = self.device.write(p.double_bytes(chunk))
                except TransportTimeout:
                    log.error("serial write timeout")
                    if self._write_timed_out():
                        return
                    sent = -1
                else:
                    self._write_timeouts = 0
                if sent == len(chunk) * 2:
                    self.firmbuf_used += len(chunk)
                    if self.firmbuf_used > FIRMBUF_SIZE:
                        log.error("firmware buffer tracking too high")
                    self.tx_pos += len(chunk)
                elif sent != -1:
                    log.error("serial write did not complete (%s of %s)", sent, len(chunk) * 2)
                if self._clock() - t0 > 0.1:
                    log.warning("slow serial write")
        elif self.tx_buffer:  # job finished sending
            self.job_size = 0
            self.tx_buffer = bytearray()
            self.tx_pos = 0
            if self._job_active:
                self._tx_emptied = True
                self._ready_streak = 0

    def _send_char(self, char: int) -> None:
        if self.device is None:
            return
        try:
            self.device.write(bytes((char, char)))  # by protocol send twice
        except TransportTimeout:
            log.error("serial write timeout (control char)")
            self._write_timed_out()
        else:
            self._write_timeouts = 0

    def _write_timed_out(self) -> bool:
        """Count a write timeout; after a few in a row the USB link is treated as gone."""
        self._write_timeouts += 1
        if self._write_timeouts < WRITE_TIMEOUTS_TO_DISCONNECT:
            return False
        self._disconnected("USB writes to the controller keep timing out")
        return True

    # ------------------------------------------------------------------ Machine API

    def status(self) -> MachineStatus:
        with self.lock:
            raw = dict(self._status)
            raw["serial"] = self.device is not None
            if self.device is None:
                raw["ready"] = False
            return MachineStatus(
                connected=raw["serial"],
                ready=bool(raw["ready"]),
                paused=self._paused,
                busy=self._job_active,
                progress=raw["progress"],
                pos=tuple(raw["pos"]),  # type: ignore[arg-type]
                firmware_version=raw["firmver"],
                stops=frozenset(raw["stops"]),
                door_open=bool(raw["info"].get("door")),
                chiller_off=bool(raw["info"].get("chiller")),
                fw_idle=raw.get("fw_idle"),
                underruns=raw["underruns"],
                raw=raw,
            )

    def send_bytes(self, data: bytes) -> None:
        """Queue already-encoded protocol bytes (not doubled)."""
        with self.lock:
            self.tx_buffer += data
            self.job_size += len(data)

    def run(self, op_list: Sequence[ops_mod.Op]) -> None:
        data = encode(op_list)
        with self.lock:
            if self.device is None:
                raise ConnectError("not connected")
            self._job_active = True
            self._job_kind = "job"
            self._tx_emptied = False
            self._ready_streak = 0
            self.send_bytes(data)

    def job_finished(self) -> bool:
        with self.lock:
            return not self._job_active

    def pause(self) -> None:
        # Pausing only holds back unsent bytes; whatever the firmware has buffered
        # (up to 256 bytes + its planner queue) still runs, as in the old app.
        with self.lock:
            if self.tx_buffer:
                self._paused = True

    def unpause(self) -> None:
        with self.lock:
            self._paused = False

    def stop(self) -> None:
        with self.lock:
            self.tx_buffer = bytearray()
            self.tx_pos = 0
            self.job_size = 0
            self._paused = False
            self._job_active = False
            self.request_stop = True

    def clear_stop(self) -> None:
        with self.lock:
            self.request_resume = True

    def home(self) -> bool:
        with self.lock:
            if self.device is None:
                return False
            if not (self._status["ready"] or self._status["stops"]):
                log.warning("ignoring homing while a job is running")
                return False
            self._start_homing()
            return True

    @property
    def port(self) -> str | None:
        with self.lock:
            return getattr(self.device, "port", None)

    def limit_backoff_supported(self) -> bool:
        """Can the firmware move off a pressed switch without homing (direction-aware limits)?"""
        if self._limit_backoff is not None:
            return self._limit_backoff
        try:
            return float(self._status.get("firmver") or 0) >= BACKOFF_MIN_FIRMWARE
        except ValueError:
            return False

    def recover_from_limit(self) -> bool:
        """Get the head off a pressed limit switch; job_finished() turns True when done.

        In stop mode the firmware ignores everything but RESUME. With today's firmware
        the only thing that moves the head off a pressed switch is the homing cycle
        (homing_delimit backs off 20 mm with the limits disabled, then homes), so we
        resume and home. With direction-aware limits (limit_backoff_supported) we resume
        and step away from the tripped switch until it releases, keeping the position.
        last_recovery says which one ran.
        """
        with self.lock:
            if self.device is None:
                return False
            keys = [k for k in self._status.get("stops", {}) if k in _AWAY]
            if keys and self.limit_backoff_supported():
                self._start_backoff(keys)
            else:
                self._start_homing()
            return True

    @property
    def last_recovery(self) -> str:
        """What the last recover_from_limit() did: "backoff" or "homing"."""
        return self._last_recovery

    def _start_backoff(self, keys: list[str]) -> None:
        assert self.device is not None
        self._last_recovery = "backoff"
        self.tx_buffer = bytearray()
        self.tx_pos = 0
        self.job_size = 0
        self._paused = False
        self.request_resume = False
        self._send_char(p.CMD_RESUME)
        self.firmbuf_used = 0
        pos = list(self._status["pos"])
        self._status = p.new_status(self._appver)
        self._status["serial"] = True
        self._status["pos"] = pos
        self._backoff_keys = keys
        self._backoff_steps = 0
        self._backoff_skip = 0
        self.request_status = 1
        self._job_active = True
        self._job_kind = "backoff"
        self._tx_emptied = True
        self._ready_streak = 0

    def _backoff_frame(self, frame: dict, stops: set[str]) -> None:
        """One step of the back-off: done once two ready frames show the switch released."""
        if stops - p.LIMIT_STOP_KEYS:
            self._job_active = False  # some other error: give up, leave it to the operator
            return
        if not frame["ready"]:
            self._ready_streak = 0
            return
        if self._backoff_skip:  # this frame may predate the last step: wait for a fresh one
            self._backoff_skip -= 1
            return
        if not stops & set(self._backoff_keys):
            self._ready_streak += 1
            if self._ready_streak >= READY_FRAMES_TO_FINISH:
                self._job_active = False
            return
        self._ready_streak = 0
        if self._backoff_steps >= BACKOFF_MAX_STEPS:
            log.error("limit back-off: switch still pressed after %d mm", self._backoff_steps)
            self._job_active = False
            return
        target = list(frame["pos"][:2])
        for k in self._backoff_keys:
            axis, sign = _AWAY[k]
            target[axis] += sign * BACKOFF_STEP_MM
        self._backoff_steps += 1
        self._backoff_skip = 1
        # written now, not queued: frames still carrying the switch flag clear tx_buffer
        data = p.double_bytes(encode([ops_mod.SetIntensity(0), ops_mod.SetFeedrate(BACKOFF_FEED),
                                      ops_mod.Absolute(), ops_mod.Move(target[0], target[1])]))
        assert self.device is not None
        try:
            if self.device.write(data) == len(data):
                self.firmbuf_used += len(data) // 2
        except TransportTimeout:
            log.error("serial write timeout during limit back-off")

    def homing_in_progress(self) -> bool:
        with self.lock:
            return self._job_active and self._job_kind == "homing"

    def _start_homing(self) -> None:
        """RESUME (harmless when not stopped) then the homing command, both written now.

        The homing byte goes straight to the port rather than through tx_buffer: while a
        switch is still pressed every status frame carries its flag, and each such frame
        empties tx_buffer (stop-mode housekeeping), which could drop a queued homing byte.
        """
        assert self.device is not None
        self._last_recovery = "homing"
        self.tx_buffer = bytearray()
        self.tx_pos = 0
        self.job_size = 0
        self._paused = False
        self.request_resume = False
        self._send_char(p.CMD_RESUME)
        self.firmbuf_used = 0  # a resume resets the firmware's rx buffer
        self._status = p.new_status(self._appver)
        self._status["serial"] = True
        try:
            sent = self.device.write(p.double_bytes(bytes((p.CMD_HOMING,))))
        except TransportTimeout:
            sent = 0
        if sent == 2:
            self.firmbuf_used += 1
        else:
            log.error("serial write of the homing command failed")
        self.request_status = 1
        self._job_active = True
        self._job_kind = "homing"
        self._tx_emptied = True
        self._ready_streak = 0

    def air_assist(self, on: bool) -> None:
        with self.lock:
            self.send_bytes(bytes((p.CMD_AIR_ENABLE if on else p.CMD_AIR_DISABLE,)))


def find_controller(baudrate: int) -> str | None:
    """Find the port with Driveboard firmware (it says '~' on reset).

    Same strategy as the old app: try Arduino-looking ports first, then all ports,
    then fall back to an Arduino without firmware.
    """
    import serial
    from serial.tools import list_ports

    ports = sorted(list_ports.comports())
    arduinos = [pt.device for pt in ports if "uino" in (pt.description or "")]
    for device in arduinos + [pt.device for pt in ports if pt.device not in arduinos]:
        try:
            with serial.Serial(port=device, baudrate=baudrate, timeout=2.0) as s:
                if bytes((p.INFO_HELLO,)) in s.read(8):
                    return device
        except serial.SerialException:
            pass
    return arduinos[0] if arduinos else None
