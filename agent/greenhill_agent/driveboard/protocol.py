"""Driveboard serial protocol: byte constants, number encoding, status parsing.

Ported from driveboardapp `backend/driveboard.py` (Python 2) and checked against
`firmware/src/protocol.h`. The firmware is unchanged, so every value here must stay
byte-for-byte identical to the original.

Wire format summary (see firmware/src/protocol.c for the long version):
- Markers are ASCII; numbers are 4 bytes in [128, 255] sent *before* the marker they
  belong to (``<num>x<num>yB`` = line to x,y).
- Every byte on the wire is sent twice; the firmware compares and drops the copy.
- Raster pixel data is framed by RASTER_DATA_START / RASTER_DATA_END after the
  raster move it belongs to.
"""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass, field
from typing import Any, Iterable

# ---- host -> firmware: control chars (handled in the rx interrupt, bypass the buffer)
CMD_STOP = 1
CMD_RESUME = 2
CMD_STATUS = 3
CMD_SUPERSTATUS = 4
CMD_CHUNK_PROCESSED = 5  # firmware -> host flow control
STATUS_END = 6  # firmware -> host, end of status frame
CMD_RASTER_DATA_START = 16
CMD_RASTER_DATA_END = 17

# ---- host -> firmware: buffered commands
CMD_NONE = ord("A")
CMD_LINE = ord("B")
CMD_DWELL = ord("C")
CMD_RASTER = ord("D")
CMD_REF_RELATIVE = ord("E")
CMD_REF_ABSOLUTE = ord("F")
CMD_REF_STORE = ord("G")
CMD_REF_RESTORE = ord("H")
CMD_HOMING = ord("I")
CMD_OFFSET_STORE = ord("J")
CMD_OFFSET_RESTORE = ord("K")
CMD_AIR_ENABLE = ord("L")
CMD_AIR_DISABLE = ord("M")
CMD_AUX_ENABLE = ord("N")
CMD_AUX_DISABLE = ord("O")

PARAM_TARGET_X = ord("x")
PARAM_TARGET_Y = ord("y")
PARAM_TARGET_Z = ord("z")
PARAM_FEEDRATE = ord("f")
PARAM_INTENSITY = ord("s")
PARAM_DURATION = ord("d")
PARAM_PIXEL_WIDTH = ord("p")
PARAM_OFFSET_X = ord("h")
PARAM_OFFSET_Y = ord("i")
PARAM_OFFSET_Z = ord("j")

# ---- firmware -> host: stop/error flags (chars in [!-@])
ERROR_SERIAL_STOP_REQUEST = ord("!")
ERROR_RX_BUFFER_OVERFLOW = ord('"')
ERROR_LIMIT_HIT_X1 = ord("$")
ERROR_LIMIT_HIT_X2 = ord("%")
ERROR_LIMIT_HIT_Y1 = ord("&")
ERROR_LIMIT_HIT_Y2 = ord("*")
ERROR_LIMIT_HIT_Z1 = ord("+")
ERROR_LIMIT_HIT_Z2 = ord("-")
ERROR_INVALID_MARKER = ord("#")
ERROR_INVALID_DATA = ord(":")
ERROR_INVALID_COMMAND = ord("<")
ERROR_INVALID_PARAMETER = ord(">")
ERROR_TRANSMISSION_ERROR = ord("=")

# stop flag byte -> key used in status['stops'] (same keys as the old app)
STOP_KEYS: dict[int, str] = {
    ERROR_LIMIT_HIT_X1: "x1",
    ERROR_LIMIT_HIT_X2: "x2",
    ERROR_LIMIT_HIT_Y1: "y1",
    ERROR_LIMIT_HIT_Y2: "y2",
    ERROR_LIMIT_HIT_Z1: "z1",
    ERROR_LIMIT_HIT_Z2: "z2",
    ERROR_SERIAL_STOP_REQUEST: "requested",
    ERROR_RX_BUFFER_OVERFLOW: "buffer",
    ERROR_INVALID_MARKER: "marker",
    ERROR_INVALID_DATA: "data",
    ERROR_INVALID_COMMAND: "command",
    ERROR_INVALID_PARAMETER: "parameter",
    ERROR_TRANSMISSION_ERROR: "transmission",
}
LIMIT_STOP_KEYS = frozenset({"x1", "x2", "y1", "y2", "z1", "z2"})

# Human-readable text for the kiosk / job log.
STOP_MESSAGES: dict[str, str] = {
    "x1": "Limit switch hit (x1)",
    "x2": "Limit switch hit (x2)",
    "y1": "Limit switch hit (y1)",
    "y2": "Limit switch hit (y2)",
    "z1": "Limit switch hit (z1)",
    "z2": "Limit switch hit (z2)",
    "requested": "Stopped by request",
    "buffer": "Firmware rx buffer overflow",
    "marker": "Firmware got an invalid marker",
    "data": "Firmware got invalid data",
    "command": "Firmware got an invalid command",
    "parameter": "Firmware got an invalid parameter",
    "transmission": "Serial transmission error",
}

# ---- firmware -> host: info flags (chars in [A-Z])
INFO_IDLE_YES = ord("A")
INFO_DOOR_OPEN = ord("B")
INFO_CHILLER_OFF = ord("C")

# ---- firmware -> host: info params (chars in [a-z], preceded by 4 data bytes)
INFO_POS_X = ord("x")
INFO_POS_Y = ord("y")
INFO_POS_Z = ord("z")
INFO_VERSION = ord("v")
INFO_BUFFER_UNDERRUN = ord("w")
INFO_STACK_CLEARANCE = ord("u")
INFO_OFFSET_X = ord("a")
INFO_OFFSET_Y = ord("b")
INFO_OFFSET_Z = ord("c")
INFO_FEEDRATE = ord("g")
INFO_INTENSITY = ord("h")
INFO_DURATION = ord("i")
INFO_PIXEL_WIDTH = ord("j")

INFO_HELLO = ord("~")  # sent once by the firmware on boot

# Reverse lookup of host->firmware markers, for debug dumps and test diffs.
TX_MARKER_NAMES: dict[int, str] = {
    1: "CMD_STOP", 2: "CMD_RESUME", 3: "CMD_STATUS", 4: "CMD_SUPERSTATUS",
    5: "CMD_CHUNK_PROCESSED", 16: "CMD_RASTER_DATA_START", 17: "CMD_RASTER_DATA_END",
    6: "STATUS_END",
    ord("A"): "CMD_NONE", ord("B"): "CMD_LINE", ord("C"): "CMD_DWELL",
    ord("D"): "CMD_RASTER", ord("E"): "CMD_REF_RELATIVE", ord("F"): "CMD_REF_ABSOLUTE",
    ord("G"): "CMD_REF_STORE", ord("H"): "CMD_REF_RESTORE", ord("I"): "CMD_HOMING",
    ord("J"): "CMD_OFFSET_STORE", ord("K"): "CMD_OFFSET_RESTORE",
    ord("L"): "CMD_AIR_ENABLE", ord("M"): "CMD_AIR_DISABLE",
    ord("N"): "CMD_AUX_ENABLE", ord("O"): "CMD_AUX_DISABLE",
    ord("x"): "PARAM_TARGET_X", ord("y"): "PARAM_TARGET_Y", ord("z"): "PARAM_TARGET_Z",
    ord("f"): "PARAM_FEEDRATE", ord("s"): "PARAM_INTENSITY", ord("d"): "PARAM_DURATION",
    ord("p"): "PARAM_PIXEL_WIDTH", ord("h"): "PARAM_OFFSET_X", ord("i"): "PARAM_OFFSET_Y",
    ord("j"): "PARAM_OFFSET_Z",
}

# Fixed-point range of a protocol number: 28 bits, 3 decimals, offset by 2**27.
_NUM_OFFSET = 134217.728


def encode_number(val: float) -> bytes:
    """Encode a number as the 4 data bytes the firmware expects.

    Python 2's round() rounds half away from zero; Python 3's rounds half to even.
    The argument is always positive here (val >= -134217.728) and < 2**28, where
    floor(x + 0.5) is exact, so this reproduces the old bytes exactly.
    """
    num = int(math.floor((val + _NUM_OFFSET) * 1000 + 0.5))
    return bytes((
        (num & 127) + 128,
        ((num & (127 << 7)) >> 7) + 128,
        ((num & (127 << 14)) >> 14) + 128,
        ((num & (127 << 21)) >> 21) + 128,
    ))


def decode_number(chars: Iterable[int]) -> float:
    """Inverse of encode_number (same formula as firmware get_curent_value)."""
    c0, c1, c2, c3 = chars
    return ((c3 - 128) * 2097152 + (c2 - 128) * 16384 + (c1 - 128) * 128 + (c0 - 128)
            - 134217728) / 1000.0


def encode_param(param: int, val: float) -> bytes:
    return encode_number(val) + bytes((param,))


def encode_pixel(val: int) -> int:
    """Grayscale 0..255 (0 = black = full power) -> raster data byte [128, 255]."""
    return int(0.5 * (255 - val)) + 128


def intensity_value(percent: float) -> float:
    """Percent power -> the 0..255 value sent as PARAM_INTENSITY.

    The firmware stores intensity as uint8 (truncating), so we send the integer it
    will actually use. This also matches the old app byte-for-byte for the integer
    percentages its UI produced (Python 2 `255*val/100` was integer division).
    """
    return float(max(min(int(255 * percent / 100), 255), 0))


def double_bytes(data: bytes) -> bytes:
    """By protocol every byte goes over the wire twice (cheap transmission check)."""
    out = bytearray(len(data) * 2)
    out[0::2] = data
    out[1::2] = data
    return bytes(out)


def describe_tx(data: bytes) -> list[str]:
    """Decode a host->firmware byte stream (not doubled) into readable tokens.

    Used for debugging and for readable golden-test diffs. Numbers are folded into
    the marker they precede, e.g. ``PARAM_TARGET_X=12.5``.
    """
    out: list[str] = []
    pending: list[int] = []
    in_raster = False
    raster_count = 0
    for b in data:
        if in_raster:
            if b == CMD_RASTER_DATA_END:
                out.append(f"RASTER_DATA[{raster_count}]")
                in_raster = False
            else:
                raster_count += 1
            continue
        if b > 127:
            pending.append(b)
            continue
        name = TX_MARKER_NAMES.get(b, f"?{b}")
        if b == CMD_RASTER_DATA_START:
            in_raster, raster_count = True, 0
            continue
        if len(pending) == 4:
            out.append(f"{name}={decode_number(pending):.3f}")
        else:
            out.append(name if not pending else f"{name}(bad data {pending})")
        pending = []
    return out


def new_status(appver: str = "") -> dict[str, Any]:
    """Status dict with the same keys/defaults as the old app (the web UI mirrors them)."""
    return {
        "ready": False,  # hardware idle (or in stop mode) and nothing left to send
        "serial": False,
        "appver": appver,
        "firmver": None,
        "paused": False,
        "pos": [0.0, 0.0, 0.0],
        "underruns": 0,  # times the firmware waited on serial data
        "stackclear": 999999,  # minimal stack clearance (must stay above 0)
        "progress": 1.0,
        "stops": {},  # keys from STOP_KEYS values
        "info": {},  # keys: door, chiller
        # super status
        "offset": [0.0, 0.0, 0.0],
        "feedrate": 0.0,
        "intensity": 0.0,
        "duration": 0.0,
        "pixelwidth": 0.0,
    }


@dataclass
class ParseEvents:
    """What happened while feeding a chunk of received bytes to StatusParser."""

    chunks_processed: int = 0  # CMD_CHUNK_PROCESSED count (each frees TX_CHUNK_SIZE)
    frames: list[dict[str, Any]] = field(default_factory=list)  # completed status frames
    stop_markers: list[int] = field(default_factory=list)  # stop flags seen (triggers housekeeping)
    errors: list[str] = field(default_factory=list)
    # per frame: did the firmware say idle (empty rx buffer, no moves queued), whatever the host has pending
    frame_idle: list[bool] = field(default_factory=list)
    hello: bool = False  # INFO_HELLO: the controller just (re)started


class StatusParser:
    """Incremental parser for the firmware -> host byte stream.

    Mirrors SerialLoopClass._serial_read in the old app. It is pure (no I/O); the
    driver decides what to do with the events. ``ready`` needs to know whether the
    host still has unsent bytes, so the caller passes ``host_tx_pending``.
    """

    def __init__(self) -> None:
        self._s = new_status()
        self._pdata: list[int] = []
        self._idle = False

    def reset(self) -> None:
        self._s = new_status()
        self._pdata = []
        self._idle = False

    def feed(self, data: bytes, host_tx_pending: bool) -> ParseEvents:
        ev = ParseEvents()
        s = self._s
        for b in data:
            if b < 32:  # flow control
                if b == CMD_CHUNK_PROCESSED:
                    ev.chunks_processed += 1
                elif b == STATUS_END:
                    ev.frames.append(copy.deepcopy(s))
                    ev.frame_idle.append(self._idle)
                    self._idle = False
                    # Start the next frame; underruns/stackclear only arrive when
                    # they change, so carry them over (as the old app did).
                    nxt = new_status()
                    nxt["underruns"] = s["underruns"]
                    nxt["stackclear"] = s["stackclear"]
                    nxt["firmver"] = s["firmver"]
                    nxt["offset"] = list(s["offset"])
                    for k in ("feedrate", "intensity", "duration", "pixelwidth"):
                        nxt[k] = s[k]
                    self._s = s = nxt
            elif 31 < b < 65:  # stop/error flags [!-@]
                key = STOP_KEYS.get(b)
                if key is None:
                    ev.errors.append(f"invalid stop marker {b}")
                else:
                    s["stops"][key] = True
                ev.stop_markers.append(b)
                self._pdata = []
                s["ready"] = True  # ready, but in stop mode
            elif 64 < b < 91:  # info flags [A-Z]
                if b == INFO_IDLE_YES:
                    self._idle = True
                    if not host_tx_pending:
                        s["ready"] = True
                elif b == INFO_DOOR_OPEN:
                    s["info"]["door"] = True
                elif b == INFO_CHILLER_OFF:
                    s["info"]["chiller"] = True
                else:
                    ev.errors.append(f"invalid info flag {b}")
                self._pdata = []
            elif 96 < b < 123:  # params [a-z]
                if len(self._pdata) != 4:
                    ev.errors.append(f"param {chr(b)} without 4 data bytes")
                    self._pdata = []
                    continue
                num = decode_number(self._pdata)
                self._pdata = []
                if b == INFO_POS_X:
                    s["pos"][0] = num
                elif b == INFO_POS_Y:
                    s["pos"][1] = num
                elif b == INFO_POS_Z:
                    s["pos"][2] = num
                elif b == INFO_VERSION:
                    s["firmver"] = str(int(num) / 100.0)
                elif b == INFO_BUFFER_UNDERRUN:
                    s["underruns"] = num
                elif b == INFO_STACK_CLEARANCE:
                    s["stackclear"] = num
                elif b == INFO_OFFSET_X:
                    s["offset"][0] = num
                elif b == INFO_OFFSET_Y:
                    s["offset"][1] = num
                elif b == INFO_OFFSET_Z:
                    s["offset"][2] = num
                elif b == INFO_FEEDRATE:
                    s["feedrate"] = num
                elif b == INFO_INTENSITY:
                    s["intensity"] = 100 * num / 255
                elif b == INFO_DURATION:
                    s["duration"] = num
                elif b == INFO_PIXEL_WIDTH:
                    s["pixelwidth"] = num
                else:
                    ev.errors.append(f"invalid param {chr(b)}")
            elif b > 127:  # data
                if len(self._pdata) < 4:
                    self._pdata.append(b)
                else:
                    ev.errors.append("invalid data (more than 4 bytes)")
            else:
                # includes INFO_HELLO '~', which only appears right after reset
                if b == INFO_HELLO:
                    ev.hello = True
                else:
                    ev.errors.append(f"invalid marker {b}")
                self._pdata = []
        return ev
