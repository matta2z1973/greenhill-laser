"""Byte transport under a machine driver: a real serial port or a test double.

Drivers only talk to this small interface, so tests (and `run --simulate`) plug in
a fake and never touch a real COM port.
"""

from __future__ import annotations

from typing import Protocol


class Transport(Protocol):
    def read(self, size: int) -> bytes:
        """Non-blocking read of up to `size` bytes (b'' when nothing is waiting)."""

    def write(self, data: bytes) -> int:
        """Write and return the number of bytes written."""

    def reset_input_buffer(self) -> None: ...

    def reset_output_buffer(self) -> None: ...

    def set_dtr(self, value: bool) -> None: ...

    def close(self) -> None: ...


class TransportTimeout(Exception):
    """A write timed out (pyserial SerialTimeoutException, normalised)."""


class SerialTransport:
    """pyserial-backed transport.

    read timeout 0 makes read() non-blocking; the write timeout is generous because
    we only ever write one small chunk at a time (same settings as the old app).
    """

    def __init__(self, port: str, baudrate: int, write_timeout: float = 4.0) -> None:
        import serial  # imported lazily so tests never need a port

        self._serial_mod = serial
        self.port = port  # the agent hands this to avrdude for a firmware update
        self._dev = serial.Serial(port, baudrate, timeout=0, write_timeout=write_timeout)

    def read(self, size: int) -> bytes:
        return self._dev.read(size)

    def write(self, data: bytes) -> int:
        try:
            n = self._dev.write(data)
        except self._serial_mod.SerialTimeoutException as e:
            raise TransportTimeout(str(e)) from e
        return len(data) if n is None else n

    def reset_input_buffer(self) -> None:
        self._dev.reset_input_buffer()

    def reset_output_buffer(self) -> None:
        self._dev.reset_output_buffer()

    def set_dtr(self, value: bool) -> None:
        self._dev.dtr = value

    def close(self) -> None:
        self._dev.close()


def list_serial_ports() -> list[tuple[str, str, str]]:
    """(device, description, hwid) for every serial port the OS reports."""
    from serial.tools import list_ports

    return [(p.device, p.description, p.hwid) for p in sorted(list_ports.comports())]
