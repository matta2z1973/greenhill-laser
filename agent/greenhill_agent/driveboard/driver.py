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
    ) -> None:
        self._factory = transport_factory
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

        self._job_active = False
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
        log.info("Controller says hello")
        with self.lock:
            self.device = dev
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
        log.error("serial got disconnected: %s", why)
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
                self._serial_write()
            except (OSError, ValueError) as e:
                self._disconnected(str(e))
                return
            now = self._clock()
            if now - self._last_status_request > STATUS_INTERVAL:
                self.request_status = 2 if self._status["ready"] else 1
                self._last_status_request = now

    def _serial_read(self) -> None:
        assert self.device is not None
        data = self.device.read(RX_CHUNK_SIZE)
        if not data:
            return
        ev = self._parser.feed(data, host_tx_pending=bool(self.tx_buffer))
        for err in ev.errors:
            log.error("firmware stream: %s", err)
        self.firmbuf_used -= TX_CHUNK_SIZE * ev.chunks_processed
        if self.firmbuf_used < 0:
            log.error("firmware buffer tracking too low")
        if ev.stop_markers:
            self._on_stop_markers(ev.stop_markers)
        for frame in ev.frames:
            self._on_frame(frame)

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
        self._job_active = False
        assert self.device is not None
        self.device.reset_output_buffer()

    def _on_frame(self, frame: dict) -> None:
        frame["paused"] = self._paused
        frame["serial"] = self.device is not None
        frame["appver"] = self._appver
        frame["progress"] = 1.0 if self.job_size == 0 else round(self.tx_pos / self.job_size, 3)
        self._status = frame
        if self._job_active and self._tx_emptied:
            if frame["stops"]:
                self._job_active = False
            elif frame["ready"]:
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
                    sent = -1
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
        assert self.device is not None
        try:
            self.device.write(bytes((char, char)))  # by protocol send twice
        except TransportTimeout:
            log.error("serial write timeout (control char)")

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

    def home(self) -> None:
        with self.lock:
            if self._status["ready"] or self._status["stops"]:
                self.request_resume = True  # recover from stop mode first
                self.send_bytes(bytes((p.CMD_HOMING,)))
            else:
                log.warning("ignoring homing while a job is running")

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
