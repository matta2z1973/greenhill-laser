"""The Machine interface the rest of the agent talks to.

The Driveboard driver implements it today; a GRBL controller would be another
implementation (plus its own op encoder) without touching the compiler, kiosk or
job sources.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Sequence

from .driveboard.protocol import LIMIT_STOP_KEYS, STOP_MESSAGES
from .ops import Op


# Where each limit switch is, for messages. Home is X1/Y1: the firmware homes toward -X
# then -Y (stepper.c stepper_homing_cycle), which is the bed's top-left (back-left) corner.
LIMIT_NAMES: dict[str, str] = {
    "x1": "the left-hand X limit (home side)",
    "x2": "the right-hand X limit",
    "y1": "the back Y limit (home side)",
    "y2": "the front Y limit",
    "z1": "the top Z limit",
    "z2": "the bottom Z limit",
}


def limit_names(stops: frozenset[str] | set[str]) -> str:
    """"the right-hand X limit" / "the right-hand X limit and the front Y limit"."""
    names = [LIMIT_NAMES[k] for k in sorted(stops) if k in LIMIT_NAMES]
    return " and ".join(names)


@dataclass
class MachineStatus:
    connected: bool = False
    ready: bool = False  # idle with nothing left to send (may still be in stop mode)
    paused: bool = False
    busy: bool = False  # a job is being sent or executed
    progress: float = 1.0  # 0..1 of the current job's bytes sent
    pos: tuple[float, float, float] = (0.0, 0.0, 0.0)
    firmware_version: str | None = None
    stops: frozenset[str] = frozenset()  # stop conditions, see protocol.STOP_KEYS
    door_open: bool = False
    chiller_off: bool = False
    # the controller reports it has nothing left to execute (None: no frame yet / unknown).
    # A pause only holds back unsent bytes, so this is how the agent knows the head stopped.
    fw_idle: bool | None = None
    underruns: float = 0
    raw: dict[str, Any] = field(default_factory=dict)  # driver-specific status

    @property
    def stopped(self) -> bool:
        return bool(self.stops)

    @property
    def only_user_stop(self) -> bool:
        """In stop mode only because someone pressed Stop (safe to clear and go)."""
        return self.stops == frozenset({"requested"})

    @property
    def limit_hit(self) -> bool:
        return bool(self.stops & LIMIT_STOP_KEYS)

    def start_blockers(self) -> list[str]:
        """Why a job may not start right now; empty list means it may."""
        why: list[str] = []
        if not self.connected:
            why.append("Machine not connected")
            return why
        if self.busy:
            why.append("A job is already running")
        elif not self.ready:
            why.append("Machine is busy")
        if self.paused:
            why.append("Machine is paused")
        if self.door_open:
            why.append("Door is open")
        if self.chiller_off:
            why.append("Chiller is off")
        if self.stops and not self.only_user_stop:
            why.extend(STOP_MESSAGES.get(k, k) for k in sorted(self.stops))
            why.append("Home the machine to clear the error")
        return why


class Machine(ABC):
    """A laser controller that can execute a compiled op list."""

    # why the connection last dropped (for the failed job's message), if the driver knows
    last_disconnect: str | None = None

    @abstractmethod
    def connect(self) -> None:
        """Open the connection; raises on failure."""

    @abstractmethod
    def close(self) -> None: ...

    @abstractmethod
    def status(self) -> MachineStatus: ...

    @abstractmethod
    def run(self, ops: Sequence[Op]) -> None:
        """Queue a compiled job. Caller must check status().start_blockers() first."""

    @abstractmethod
    def job_finished(self) -> bool:
        """True once everything queued by run() has been sent and executed."""

    @abstractmethod
    def pause(self) -> None: ...

    @abstractmethod
    def unpause(self) -> None: ...

    @abstractmethod
    def stop(self) -> None:
        """Stop now: discard queued commands and halt motion (laser off)."""

    @abstractmethod
    def clear_stop(self) -> None:
        """Leave stop mode so new commands are accepted."""

    @abstractmethod
    def home(self) -> bool:
        """Start the homing cycle (also clears a stop condition). False if it can't start now
        (busy with a job). job_finished() turns True when the head is home."""

    @abstractmethod
    def recover_from_limit(self) -> bool:
        """Get off a pressed limit switch after a limit stop, then be ready for commands.
        job_finished() turns True when done. Today this is "clear the stop, then home",
        because that is all the firmware can do (see the driver for the planned firmware
        hook)."""

    def homing_in_progress(self) -> bool:
        return False

    def limit_backoff_supported(self) -> bool:
        """Direction-aware limit firmware (26.00+): the head can move off, or along, a
        pressed switch without homing."""
        return False

    @property
    def port(self) -> str | None:
        """The serial port it is connected on (for a firmware update), if known."""
        return None

    @property
    def last_recovery(self) -> str:
        """What the last recover_from_limit() did: "homing" or "backoff" (moved off the
        switch in place, position kept; needs direction-aware limits in the firmware)."""
        return "homing"

    @abstractmethod
    def air_assist(self, on: bool) -> None: ...
