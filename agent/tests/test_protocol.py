from __future__ import annotations

import pytest

from greenhill_agent.driveboard import protocol as p


def old_send_param_bytes(val: float) -> bytes:
    """The old Python 2 encoding, with py2 round() (half away from zero) emulated."""
    from decimal import ROUND_HALF_UP, Decimal

    num = int(Decimal((val + 134217.728) * 1000).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return bytes(((num & 127) + 128, ((num & (127 << 7)) >> 7) + 128,
                  ((num & (127 << 14)) >> 14) + 128, ((num & (127 << 21)) >> 21) + 128))


@pytest.mark.parametrize("val", [0, 0.0, 1, -1, 12.3456, 1220, 610.0004, -0.0005, 0.0005,
                                 6000, 134217.727, -134217.728, 255, 0.2, 0.1, 99.9995])
def test_encode_number_matches_old_python2_encoding(val: float) -> None:
    assert p.encode_number(val) == old_send_param_bytes(val)


@pytest.mark.parametrize("val", [0.0, 1.5, -3.25, 1219.999, 0.001, 600.0])
def test_encode_decode_roundtrip(val: float) -> None:
    data = p.encode_number(val)
    assert all(128 <= b <= 255 for b in data)
    assert p.decode_number(data) == pytest.approx(round(val, 3), abs=1e-9)


def test_intensity_matches_firmware_uint8() -> None:
    assert p.intensity_value(80) == 204.0  # py2: 255*80/100 == 204
    assert p.intensity_value(33) == 84.0  # py2 int division: 84 (not 84.15)
    assert p.intensity_value(33.5) == 85.0  # firmware truncates 85.425 -> 85
    assert p.intensity_value(100) == 255.0
    assert p.intensity_value(0) == 0.0
    assert p.intensity_value(150) == 255.0  # clamped like the old code


def test_pixel_encoding() -> None:
    assert p.encode_pixel(0) == 255  # black = full power
    assert p.encode_pixel(255) == 128  # white = off
    assert p.encode_pixel(254) == 128
    assert p.encode_pixel(128) == 191


def test_double_bytes() -> None:
    assert p.double_bytes(b"AB\x01") == b"AABB\x01\x01"


def frame(*parts: bytes) -> bytes:
    return b"".join(parts) + bytes((p.STATUS_END,))


def test_status_parser_ready_frame_with_superstatus() -> None:
    parser = p.StatusParser()
    data = frame(b"A", p.encode_param(p.INFO_POS_X, 10.5), p.encode_param(p.INFO_POS_Y, 20.25),
                 p.encode_param(p.INFO_POS_Z, 0), p.encode_param(p.INFO_VERSION, 1408),
                 p.encode_param(p.INFO_INTENSITY, 255), p.encode_param(p.INFO_FEEDRATE, 6000))
    ev = parser.feed(data, host_tx_pending=False)
    assert len(ev.frames) == 1 and not ev.errors
    f = ev.frames[0]
    assert f["ready"] is True
    assert f["pos"] == [10.5, 20.25, 0.0]
    assert f["firmver"] == "14.08"
    assert f["intensity"] == 100.0
    assert f["feedrate"] == 6000.0
    assert f["stops"] == {} and f["info"] == {}


def test_status_parser_not_ready_while_host_has_data() -> None:
    ev = p.StatusParser().feed(frame(b"A"), host_tx_pending=True)
    assert ev.frames[0]["ready"] is False


def test_status_parser_flags_stops_and_chunks() -> None:
    parser = p.StatusParser()
    data = bytes((p.CMD_CHUNK_PROCESSED, p.CMD_CHUNK_PROCESSED)) + frame(b"B", b"C", b"!")
    ev = parser.feed(data, host_tx_pending=False)
    assert ev.chunks_processed == 2
    assert ev.stop_markers == [p.ERROR_SERIAL_STOP_REQUEST]
    f = ev.frames[0]
    assert f["info"] == {"door": True, "chiller": True}
    assert f["stops"] == {"requested": True}
    assert f["ready"] is True  # "ready but in stop mode", as in the old app
    # flags don't leak into the next frame
    ev2 = parser.feed(frame(), host_tx_pending=False)
    assert ev2.frames[0]["stops"] == {} and ev2.frames[0]["info"] == {}


def test_status_parser_split_across_reads() -> None:
    parser = p.StatusParser()
    data = frame(p.encode_param(p.INFO_POS_X, 7.0))
    ev1 = parser.feed(data[:3], host_tx_pending=False)
    ev2 = parser.feed(data[3:], host_tx_pending=False)
    assert not ev1.frames and ev2.frames[0]["pos"][0] == 7.0


def test_status_parser_all_stop_codes_known() -> None:
    for code, key in p.STOP_KEYS.items():
        ev = p.StatusParser().feed(frame(bytes((code,))), host_tx_pending=False)
        assert ev.frames[0]["stops"] == {key: True}
        assert key in p.STOP_MESSAGES


def test_describe_tx() -> None:
    data = p.encode_param(p.PARAM_TARGET_X, 1.5) + b"B" + bytes((16, 200, 201, 17))
    assert p.describe_tx(data) == ["PARAM_TARGET_X=1.500", "CMD_LINE", "RASTER_DATA[2]"]
