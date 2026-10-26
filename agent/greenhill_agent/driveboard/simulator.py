"""In-memory Driveboard firmware simulator that plugs in as a Transport.

Models the parts of the firmware the host depends on: doubled-byte check, 256-byte
rx ring buffer with overflow detection, CHUNK_PROCESSED every 16 consumed bytes,
stop/resume, status frames, raster data framing and the command interpreter.
Motion is instantaneous. Used by the tests and by `run --simulate` for kiosk work
without a laser attached. It is not a substitute for testing on the machine.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from . import protocol as p

RX_BUFFER_SIZE = 256  # ring buffer holds at most 255 bytes
# Real limit switches, in table coordinates (what status reports). Home (X1/Y1) is behind the
# table origin by the firmware's CONFIG_X/Y_ORIGIN_OFFSET; X2/Y2 sit just past the nominal
# 1220 x 610 bed. "Initialize bed" measures the X2/Y2 positions.
DEFAULT_TRAVEL = (1226.0, 616.0)
HOME_OFFSET = 5.0
HARD_STOP_PAST = 5.0  # mm past a switch where the frame stops the carriage
_PRESSED_EPS = 1e-9


@dataclass
class SimState:
    target: list[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    feedrate: float = 8000.0
    intensity: float = 0.0  # 0..255, truncated like the firmware's uint8
    duration: float = 0.0
    pixel_width: float = 0.0
    absolute: bool = True
    air: bool = False
    executed: list[tuple] = field(default_factory=list)  # ("line"|"raster"|..., ...)


class SimulatedDriveboard:
    def __init__(self, *, consume_per_read: int = 64, version: float = 14.08,
                 travel: tuple[float, float] | None = DEFAULT_TRAVEL,
                 direction_aware_limits: bool = False) -> None:
        self.consume_per_read = consume_per_read  # how fast the "machine" eats its buffer
        self.version = version
        # travel=None: no switches at all (the head goes anywhere)
        self.travel = travel
        self.limits: dict[str, float] | None = None if travel is None else {
            "x1": -HOME_OFFSET, "x2": travel[0], "y1": -HOME_OFFSET, "y2": travel[1]}
        self.pos = [0.0, 0.0, 0.0]  # where the head is (stops short at a switch)
        # False: today's firmware, any pressed switch stops any motion (only homing gets
        # off it). True: the planned firmware change, a switch only stops motion toward it,
        # so the head can simply move away (report version >= 26 with it).
        self.direction_aware_limits = direction_aware_limits
        self.port = "SIM"
        # Hardware faults for tests: switches someone is holding down by hand, and dead
        # switches (unplugged, or the carriage misses them) that never report or stop the
        # head, which then runs into the frame HARD_STOP_PAST mm further on.
        self.hand_pressed: set[str] = set()
        self.dead_switches: set[str] = set()
        self.crashes: list[str] = []  # dead switches the head ran into the frame past
        self.door_open = False
        self.chiller_off = False
        self.hold = False  # True = machine stalls (never consumes), for flow-control tests
        self.state = SimState()
        self.closed = False

        self.rx: bytearray = bytearray()  # firmware rx ring buffer contents
        self.out: bytearray = bytearray(bytes((p.INFO_HELLO,)))
        self.stop_code: int | None = None
        self.raw_written = bytearray()  # everything the host wrote (doubled), for tests
        self._half: int | None = None  # first byte of an incomplete pair
        self._processed = 0
        self._status_req = False
        self._super_req = False
        self._raster_mode = False
        self._raster_pixels: list[int] = []
        self._pdata: list[int] = []
        self._dtr = True

    # ------------------------------------------------------------------ Transport

    def read(self, size: int) -> bytes:
        self._tick()
        data, self.out = bytes(self.out[:size]), self.out[size:]
        return data

    def write(self, data: bytes) -> int:
        self.raw_written += data
        for b in data:
            if self._half is None:
                self._half = b
                continue
            first, self._half = self._half, None
            if first != b:
                self._request_stop(p.ERROR_TRANSMISSION_ERROR)
            self._on_rx(b)
        return len(data)

    def reset_input_buffer(self) -> None:
        self.out.clear()

    def reset_output_buffer(self) -> None:
        pass  # our writes land instantly, nothing is ever pending

    def set_dtr(self, value: bool) -> None:
        if value and not self._dtr:  # DTR rising edge resets the Arduino
            self.__init__(consume_per_read=self.consume_per_read, version=self.version,  # type: ignore[misc]
                          travel=self.travel, direction_aware_limits=self.direction_aware_limits)
        self._dtr = value

    def close(self) -> None:
        self.closed = True

    # ------------------------------------------------------------------ firmware model

    @property
    def idle(self) -> bool:
        return not self.rx and self.stop_code is None

    def _request_stop(self, code: int) -> None:
        if self.stop_code is None:
            self.stop_code = code
            self.state.executed.append(("stop", chr(code)))

    def _on_rx(self, b: int) -> None:
        """Mirror of the USART_RX interrupt in serial.c."""
        if b < 16:
            if b == p.CMD_STOP:
                self._request_stop(p.ERROR_SERIAL_STOP_REQUEST)
            elif b == p.CMD_RESUME:
                self._raster_mode = False
                self.rx.clear()
                self._processed = 0
                self.stop_code = None
                self._pdata = []
            elif b == p.CMD_STATUS:
                self._status_req = True
            elif b == p.CMD_SUPERSTATUS:
                self._super_req = True
            else:
                self._request_stop(p.ERROR_INVALID_MARKER)
        elif len(self.rx) >= RX_BUFFER_SIZE - 1:
            self._request_stop(p.ERROR_RX_BUFFER_OVERFLOW)
        else:
            self.rx.append(b)

    def _tick(self) -> None:
        if not self.hold:
            for _ in range(min(self.consume_per_read, len(self.rx))):
                b = self.rx.pop(0)
                self._processed += 1
                if self._processed == 16:  # serial_read(): notify every 16 bytes
                    self.out.append(p.CMD_CHUNK_PROCESSED)
                    self._processed = 0
                if self.stop_code is None:
                    self._interpret(b)
        if self._status_req or self._super_req:
            self._write_status(self._super_req)
            self._status_req = self._super_req = False

    def _interpret(self, b: int) -> None:
        st = self.state
        if self._raster_mode:
            if b == p.CMD_RASTER_DATA_END:
                self._raster_mode = False
                st.executed.append(("raster_data", bytes(self._raster_pixels)))
            elif b > 127:
                self._raster_pixels.append(b)
            else:
                self._request_stop(p.ERROR_INVALID_MARKER)
            return
        if b == p.CMD_RASTER_DATA_START:
            self._raster_mode = True
            self._raster_pixels = []
            return
        if b > 127:
            if len(self._pdata) < 4:
                self._pdata.append(b)
            else:
                self._request_stop(p.ERROR_INVALID_DATA)
            return
        if 64 < b < 91:
            self._on_cmd(b)
        elif 96 < b < 123:
            self._on_param(b)
        else:
            self._request_stop(p.ERROR_INVALID_MARKER)
        self._pdata = []

    _LIMIT_CODES = {"x1": p.ERROR_LIMIT_HIT_X1, "x2": p.ERROR_LIMIT_HIT_X2,
                    "y1": p.ERROR_LIMIT_HIT_Y1, "y2": p.ERROR_LIMIT_HIT_Y2}

    def pressed(self) -> list[str]:
        """Switches the head is sitting on."""
        if self.limits is None:
            return []
        lim, (x, y) = self.limits, self.pos[:2]
        out = []
        if x <= lim["x1"] + _PRESSED_EPS:
            out.append("x1")
        if x >= lim["x2"] - _PRESSED_EPS:
            out.append("x2")
        if y <= lim["y1"] + _PRESSED_EPS:
            out.append("y1")
        if y >= lim["y2"] - _PRESSED_EPS:
            out.append("y2")
        out += [k for k in sorted(self.hand_pressed) if k not in out]
        return [k for k in out if k not in self.dead_switches]

    def press(self, key: str) -> None:
        """Someone presses a limit switch by hand (it reports, and blocks motion, like real)."""
        self.hand_pressed.add(key)

    def release(self, key: str) -> None:
        self.hand_pressed.discard(key)

    def _move(self, dest: list[float]) -> list[float]:
        """Move the head toward dest; stop at the first switch on the way (stepper.c checks
        the switches on every step, whichever way the head is going)."""
        start = list(self.pos)
        if self.limits is not None:
            already = self.pressed()
            if self.direction_aware_limits:
                toward = {"x1": dest[0] < start[0], "x2": dest[0] > start[0],
                          "y1": dest[1] < start[1], "y2": dest[1] > start[1]}
                already = [k for k in already if toward[k]]
            if already:
                self._request_stop(self._LIMIT_CODES[already[0]])
                return start
            t_hit, key = 1.0, None
            for axis, lo, hi in ((0, "x1", "x2"), (1, "y1", "y2")):
                a, b = start[axis], dest[axis]
                # a dead switch never trips: the frame stops the carriage a little further on
                hi_at = self.limits[hi] + (HARD_STOP_PAST if hi in self.dead_switches else 0)
                lo_at = self.limits[lo] - (HARD_STOP_PAST if lo in self.dead_switches else 0)
                if b >= hi_at and b != a:
                    t, k = (hi_at - a) / (b - a), hi
                elif b <= lo_at and b != a:
                    t, k = (lo_at - a) / (b - a), lo
                else:
                    continue
                if t < t_hit or key is None:
                    t_hit, key = t, k
            if key is not None and key in self.dead_switches:
                self.pos = [s + (e - s) * t_hit for s, e in zip(start, dest)]
                self.crashes.append(key)  # no stop, no flag: exactly the real failure
                return self.pos
            if key is not None:
                self.pos = [s + (e - s) * t_hit for s, e in zip(start, dest)]
                self.state.target = list(self.pos)  # firmware syncs its target on a stop
                self._request_stop(self._LIMIT_CODES[key])
                return self.pos
        self.pos = list(dest)
        return self.pos

    def _on_cmd(self, c: int) -> None:
        st = self.state
        if c == p.CMD_LINE:
            at = self._move(list(st.target))
            st.executed.append(("line", tuple(at), st.feedrate, st.intensity))
        elif c == p.CMD_RASTER:
            at = self._move(list(st.target))
            st.executed.append(("raster", tuple(at), st.feedrate, st.intensity, st.pixel_width))
        elif c == p.CMD_REF_ABSOLUTE:
            st.absolute = True
        elif c == p.CMD_REF_RELATIVE:
            st.absolute = False
        elif c == p.CMD_HOMING:
            # homing_delimit backs off any pressed switch, then the cycle homes and the
            # firmware moves to the table origin
            st.target = [0.0, 0.0, 0.0]
            self.pos = [0.0, 0.0, 0.0]
            st.executed.append(("homing",))
        elif c == p.CMD_AIR_ENABLE:
            st.air = True
            st.executed.append(("air", True))
        elif c == p.CMD_AIR_DISABLE:
            st.air = False
            st.executed.append(("air", False))
        elif c in (p.CMD_NONE, p.CMD_DWELL, p.CMD_REF_STORE, p.CMD_REF_RESTORE,
                   p.CMD_OFFSET_STORE, p.CMD_OFFSET_RESTORE, p.CMD_AUX_ENABLE, p.CMD_AUX_DISABLE):
            pass
        else:
            self._request_stop(p.ERROR_INVALID_COMMAND)

    def _on_param(self, c: int) -> None:
        if len(self._pdata) != 4:
            self._request_stop(p.ERROR_INVALID_DATA)
            return
        val = p.decode_number(self._pdata)
        st = self.state
        axis = {p.PARAM_TARGET_X: 0, p.PARAM_TARGET_Y: 1, p.PARAM_TARGET_Z: 2}.get(c)
        if axis is not None:
            st.target[axis] = val if st.absolute else st.target[axis] + val
        elif c == p.PARAM_FEEDRATE:
            st.feedrate = val
        elif c == p.PARAM_INTENSITY:
            st.intensity = float(int(val))
        elif c == p.PARAM_DURATION:
            st.duration = val
        elif c == p.PARAM_PIXEL_WIDTH:
            st.pixel_width = val
        elif c in (p.PARAM_OFFSET_X, p.PARAM_OFFSET_Y, p.PARAM_OFFSET_Z):
            pass
        else:
            self._request_stop(p.ERROR_INVALID_PARAMETER)

    def _write_status(self, super_: bool) -> None:
        o = self.out
        st = self.state
        if self.idle:
            o.append(p.INFO_IDLE_YES)
        if self.door_open:
            o.append(p.INFO_DOOR_OPEN)
        if self.chiller_off:
            o.append(p.INFO_CHILLER_OFF)
        if self.stop_code is not None:
            o.append(self.stop_code)
        for key in self.pressed():  # firmware always reports pressed switches
            if self._LIMIT_CODES[key] != self.stop_code:
                o.append(self._LIMIT_CODES[key])
        o += p.encode_param(p.INFO_POS_X, self.pos[0])
        o += p.encode_param(p.INFO_POS_Y, self.pos[1])
        o += p.encode_param(p.INFO_POS_Z, self.pos[2])
        o += p.encode_param(p.INFO_STACK_CLEARANCE, 1000)
        if super_:
            o += p.encode_param(p.INFO_VERSION, self.version * 100)
            o += p.encode_param(p.INFO_OFFSET_X, 0)
            o += p.encode_param(p.INFO_OFFSET_Y, 0)
            o += p.encode_param(p.INFO_OFFSET_Z, 0)
            o += p.encode_param(p.INFO_FEEDRATE, st.feedrate)
            o += p.encode_param(p.INFO_INTENSITY, st.intensity)
            o += p.encode_param(p.INFO_DURATION, st.duration)
            o += p.encode_param(p.INFO_PIXEL_WIDTH, st.pixel_width)
        o.append(p.STATUS_END)
