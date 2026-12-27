"""Typing from a phone, put back in the order it was typed.

The cloud relay handles every message in its own Lambda call, so two sent a moment apart can
arrive the wrong way round: "backspace, t" would turn "wprd" into something else than "word". A
phone numbers its keys and text (``run``: one connection, ``seq``: 0, 1, 2 ...), and whatever
arrives early waits for the ones before it. The wait is short and bounded by the caller: a
message that was lost must not stop the typing.
"""

from __future__ import annotations

MAX_HELD = 64


class TypingOrder[T]:
    """One phone's typing."""

    def __init__(self) -> None:
        self._run = ""
        self._next = 0
        self._held: dict[int, T] = {}

    @property
    def waiting(self) -> bool:
        return bool(self._held)

    def arrive(self, run: str, seq: int, item: T) -> list[T]:
        """What may be typed now, in order (nothing, while an earlier one is missing)."""
        due: list[T] = []
        if run != self._run:  # the phone connected again: numbers start over
            due = self.give_up()
            self._run, self._next = run, 0
        if seq < self._next:
            return [*due, item]  # given up on, but here after all: late is better than lost
        self._held[seq] = item
        while self._next in self._held:
            due.append(self._held.pop(self._next))
            self._next += 1
        if len(self._held) > MAX_HELD:
            due += self.give_up()
        return due

    def give_up(self) -> list[T]:
        """Stop waiting for what is missing: everything held, in order."""
        due = [self._held[seq] for seq in sorted(self._held)]
        if self._held:
            self._next = max(self._held) + 1
            self._held.clear()
        return due
