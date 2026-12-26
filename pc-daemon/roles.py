"""Owner and guest phones (plan 5H).

The first phone paired to a PC is its owner. Every phone paired after that is a guest until the
PC's user (or an owner, on the Control Center) makes it an owner: a QR code seen on the TV, or a
code a friend was shown, must not hand out the touchpad and keyboard, which reach the whole
desktop. Phones paired before this rule existed stay owners (they all were).

An owner can also change a phone's role from their own phone ("set_role"): an iPhone's home-screen
app pairs as a new phone, and its owner should not need the PC to make it theirs.

Guests get media, volume, favourites and voice commands; not the touchpad or keyboard, the QR
reset, the PC's voice and browser settings, or deleting saved pages. The PC enforces this (the
relay never needs to know). Stored in %APPDATA%\\Armrest\\roles.json.
"""

from __future__ import annotations

import contextlib
import json
import logging
from collections.abc import Iterable
from pathlib import Path
from typing import Literal

from datafiles import atomic_write_text, read_saved

log = logging.getLogger(__name__)

Role = Literal["owner", "guest"]

# Told apart at a glance; the first ones are the furthest from each other (HUES in FriendsBar.tsx).
HUES = (250, 25, 160, 340, 70, 205, 295, 115)


class RoleStore:
    def __init__(self, path: Path | None) -> None:
        self._path = path
        self._late: tuple[Path, str] | None = None  # a change another program kept out of the file
        self._guests: set[str] = set()
        self._owners: set[str] = set()
        # Phones paired over this Wi-Fi: name and when last seen. The relay lists its own phones;
        # these are known only here, and must stay listed (and removable) after a restart.
        self._wifi: dict[str, tuple[str, float]] = {}
        # What each phone is called here: (the name it gave, that name or "iPhone 2"). Kept, so a
        # friend who joins later never renames the ones who were here first.
        self._labels: dict[str, tuple[str, str]] = {}
        self._called: dict[str, str] = {}  # what a phone asked to be called ("Nick")
        self._hues: dict[str, int] = {}  # each phone's colour: kept, whatever it is called
        # True until the PC first hears which phones are paired. A roles.json from before owners
        # were recorded (or none at all) means every phone paired so far was an owner.
        self._adopting = True
        if path is not None:
            try:
                data = json.loads(read_saved(path))
                self._guests = {d for d in data.get("guests", []) if isinstance(d, str)}
                if isinstance(data.get("owners"), list):
                    self._owners = {d for d in data["owners"] if isinstance(d, str)}
                    self._adopting = False
            except (OSError, ValueError, AttributeError, TypeError):
                self._guests, self._owners, self._adopting = set(), set(), True
                data = {}
            # on its own: a damaged list of names must not cost anyone their role
            with contextlib.suppress(ValueError, AttributeError, TypeError):
                self._wifi = {
                    str(d): (str(name), float(seen))
                    for d, (name, seen) in data.get("wifi", {}).items()
                }
            with contextlib.suppress(ValueError, AttributeError, TypeError):
                self._labels = {
                    str(d): (str(given), str(label))
                    for d, (given, label) in data.get("labels", {}).items()
                }
            with contextlib.suppress(ValueError, AttributeError, TypeError):
                self._called = {str(d): str(name) for d, name in data.get("called", {}).items()}
            with contextlib.suppress(ValueError, AttributeError, TypeError):
                self._hues = {
                    str(d): int(hue) for d, hue in data.get("hues", {}).items() if int(hue) in HUES
                }

    def start_over(self) -> None:
        """A brand-new room: no phone is paired, and the first one to pair is the owner."""
        self._guests, self._owners, self._wifi, self._adopting = set(), set(), {}, False
        self._labels, self._called, self._hues = {}, {}, {}
        self._save()

    def close(self) -> None:
        """Record nothing more. The app is about to restart into a new room, and the old room's
        phones, dropping off as it stops, must not be recorded in it."""
        self._path = None

    def written(self) -> bool:
        """Whether the last change is in its file, trying again if another program kept it out."""
        if self._late is not None:
            path, text = self._late
            try:
                atomic_write_text(path, text, patient=False)
            except OSError:
                return False
            self._late = None
        return True

    def role(self, device_id: str) -> Role:
        if device_id in self._guests:
            return "guest"
        if device_id in self._owners or self._adopting or not self._owners:
            return "owner"  # a phone the PC has not met yet, while it has no owner: the first one
        return "guest"

    def strangers(self, device_ids: Iterable[str]) -> list[str]:
        """Phones in ``device_ids`` that were paired since the PC last looked: not met before.
        Empty while adopting (the phones paired before roles were recorded are not new)."""
        if self._adopting:
            return []
        known = self._guests | self._owners
        return [d for d in dict.fromkeys(device_ids) if d not in known]

    @property
    def guests(self) -> frozenset[str]:
        return frozenset(self._guests)

    @property
    def owner_name(self) -> str:
        """The name the owner gave, for a guest who needs to ask. "" when none or several did."""
        names = {self._called[d] for d in self._owners if d in self._called}
        return names.pop() if len(names) == 1 else ""

    @property
    def everyone(self) -> frozenset[str]:
        """Every phone with a recorded role, connected this session or not."""
        return frozenset(self._guests | self._owners | set(self._wifi))

    @property
    def wifi_phones(self) -> dict[str, tuple[str, float]]:
        return dict(self._wifi)

    def label(self, device_id: str, name: str) -> str:
        """The phone's name, with a number when another phone here already has it."""
        given = self._called.get(device_id) or name.strip() or "Phone"
        had = self._labels.get(device_id)
        if had is not None and had[0] == given:
            return had[1]
        taken = {label.casefold() for d, (_, label) in self._labels.items() if d != device_id}
        label, n = given, 1
        while label.casefold() in taken:
            n += 1
            label = f"{given} ({n})" if given[-1].isdigit() else f"{given} {n}"  # "Pixel 9 (2)"
        self._labels[device_id] = (given, label)
        self._save()
        return label

    def hue(self, device_id: str) -> int:
        """Its colour in every list and on the TV: the one the fewest others have."""
        if device_id not in self._hues:
            taken = list(self._hues.values())
            self._hues[device_id] = min(HUES, key=taken.count)
            self._save()
        return self._hues[device_id]

    def call(self, device_id: str, name: str) -> None:
        """The phone says whose it is; "" is the phone's own name again."""
        if name := " ".join(name.split()):
            self._called[device_id] = name
        else:
            self._called.pop(device_id, None)
        self._save()

    def saw_on_wifi(self, device_id: str, name: str, when: float) -> None:
        self._wifi[device_id] = (name, when)
        self._save()

    def meet(self, device_ids: Iterable[str], *, every_phone: bool = True) -> bool:
        """Phones the PC has heard of. A new phone is a guest once the PC has an owner.

        ``every_phone``: the list is every paired phone (relay presence), not one LAN phone
        arriving; only such a list ends the adoption of the phones paired before roles were
        recorded. Returns True when a role was recorded.
        """
        known = self._guests | self._owners
        new = [d for d in dict.fromkeys(device_ids) if d not in known]
        if not new and not (self._adopting and every_phone):
            return False
        if self._adopting:
            self._owners.update(new)  # paired before roles were recorded: they were all owners
            self._adopting = not every_phone
        else:
            for device_id in new:
                (self._guests if self._owners else self._owners).add(device_id)
        self._save()
        return True

    def set_role(self, device_id: str, role: Role) -> bool:
        """Returns True when it changed."""
        before = (set(self._guests), set(self._owners))
        if role == "guest":
            self._guests.add(device_id)
            self._owners.discard(device_id)
        else:
            self._guests.discard(device_id)
            self._owners.add(device_id)
        if (self._guests, self._owners) == before:
            return False
        self._save()
        return True

    def forget(self, device_id: str) -> None:
        """A removed phone keeps no role behind (if it ever pairs again, it is new)."""
        named = self._labels.pop(device_id, None) is not None
        named |= self._called.pop(device_id, None) is not None
        named |= self._hues.pop(device_id, None) is not None
        if named or device_id in self.everyone:
            self._wifi.pop(device_id, None)
            self._guests.discard(device_id)
            self._owners.discard(device_id)
            self._save()

    def _save(self) -> None:
        if self._path is None:
            return
        data: dict[str, object] = {
            "guests": sorted(self._guests),
            "wifi": self._wifi,
            "labels": self._labels,
            "called": self._called,
            "hues": self._hues,
        }
        if not self._adopting:  # until then the phones paired so far are owners, unrecorded
            data["owners"] = sorted(self._owners)
        text = json.dumps(data)
        try:
            atomic_write_text(self._path, text)
            self._late = None
        except OSError:  # a full disk: the roles hold until the app restarts
            self._late = (self._path, text)
            log.warning("roles could not be saved", exc_info=True)
