"""What the PC does not send over the relay, which is paid per message.

- A song or film that simply plays on: the phone counts the seconds itself, so its position is news
  only when it is not where the phone thinks (a seek, a pause, buffering).
- State that never stops changing (a page whose title scrolls): a burst goes out at once, then one
  update every few seconds. Nothing is lost, as the update that follows is the whole state.

On the home Wi-Fi everything is sent, as it costs nothing there.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

# Further off than this, the phone's clock is wrong (it counts whole seconds, and so does the PC).
DRIFT_S = 3.0
BURST = 30.0
EVERY_S = 5.0


class RelayDiet:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._playing: tuple[dict[str, Any], float] | None = None  # what phones were told, when
        self._tokens, self._at = BURST, clock()

    def forget(self) -> None:
        """No phone heard the last ones: the next one is news."""
        self._playing = None

    def plays_on(self, patch: dict[str, Any]) -> bool:
        """This patch only says that what plays went on playing."""
        playing = patch.get("now_playing")
        if set(patch) - {"now_playing", "rev"} or not isinstance(playing, dict):
            return False
        if self._playing is None or not playing.get("is_playing"):
            return False
        told, at = self._playing
        if {**told, "position_s": 0} != {**playing, "position_s": 0}:
            return False
        expected = float(told.get("position_s") or 0) + self._clock() - at
        return abs(float(playing.get("position_s") or 0) - expected) <= DRIFT_S

    def told(self, patch: dict[str, Any]) -> None:
        if "now_playing" in patch:
            playing = patch["now_playing"]
            self._playing = (playing, self._clock()) if isinstance(playing, dict) else None

    def wait_s(self) -> float:
        """0: send now (and that is counted). Otherwise this long until the next may go."""
        now = self._clock()
        self._tokens = min(BURST, self._tokens + (now - self._at) / EVERY_S)
        self._at = now
        if self._tokens < 1:
            return (1 - self._tokens) * EVERY_S
        self._tokens -= 1
        return 0.0
