"""Encode machine-neutral ops into the Driveboard byte stream (not yet doubled).

Each branch reproduces one function of the old driveboard.py API (move, feedrate,
intensity, rastermove, rasterdata, ...), so the output is byte-identical to what
the old app put in SerialLoop.tx_buffer.
"""

from __future__ import annotations

from typing import Iterable

from .. import ops
from . import protocol as p


# Grayscale -> data byte lookup; translate() keeps big images fast.
_PIXEL_TABLE = bytes(p.encode_pixel(v) for v in range(256))


def encode_op(op: ops.Op, out: bytearray) -> None:
    if isinstance(op, ops.Move):
        if op.x is not None:
            out += p.encode_param(p.PARAM_TARGET_X, op.x)
        if op.y is not None:
            out += p.encode_param(p.PARAM_TARGET_Y, op.y)
        if op.z is not None:
            out += p.encode_param(p.PARAM_TARGET_Z, op.z)
        out.append(p.CMD_LINE)
    elif isinstance(op, ops.SetFeedrate):
        out += p.encode_param(p.PARAM_FEEDRATE, op.rate)
    elif isinstance(op, ops.SetIntensity):
        out += p.encode_param(p.PARAM_INTENSITY, p.intensity_value(op.percent))
    elif isinstance(op, ops.RasterMove):
        out += p.encode_param(p.PARAM_TARGET_X, op.x)
        out += p.encode_param(p.PARAM_TARGET_Y, op.y)
        out += p.encode_param(p.PARAM_TARGET_Z, op.z)
        out.append(p.CMD_RASTER)
    elif isinstance(op, ops.RasterData):
        out.append(p.CMD_RASTER_DATA_START)
        out += bytes(op.pixels).translate(_PIXEL_TABLE)
        out.append(p.CMD_RASTER_DATA_END)
    elif isinstance(op, ops.SetPixelWidth):
        out += p.encode_param(p.PARAM_PIXEL_WIDTH, op.width)
    elif isinstance(op, ops.Absolute):
        out.append(p.CMD_REF_ABSOLUTE)
    elif isinstance(op, ops.AirAssist):
        out.append(p.CMD_AIR_ENABLE if op.on else p.CMD_AIR_DISABLE)
    elif isinstance(op, ops.Homing):
        out.append(p.CMD_HOMING)
    else:  # pragma: no cover - guarded by the Op union
        raise TypeError(f"cannot encode {op!r}")


def encode(op_list: Iterable[ops.Op]) -> bytes:
    out = bytearray()
    for op in op_list:
        encode_op(op, out)
    return bytes(out)
