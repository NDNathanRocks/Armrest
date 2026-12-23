"""Start at sign-in: the same Run entry the installer writes, through a fake registry (the real
one is never touched by tests)."""

from __future__ import annotations

import sys
import types
from pathlib import Path
from typing import Any

import pytest

import autostart


class FakeKey:
    def __init__(self, path: str) -> None:
        self.path = path

    def __enter__(self) -> FakeKey:
        return self

    def __exit__(self, *exc: object) -> None:
        return None


def fake_winreg(
    values: dict[str, str], *, refuse: bool = False, approved: dict[str, bytes] | None = None
) -> types.ModuleType:
    keys: dict[str, dict[str, Any]] = {
        autostart.RUN_KEY: values,  # type: ignore[dict-item]
        autostart.APPROVED_KEY: approved if approved is not None else {},  # type: ignore[dict-item]
    }
    reg: Any = types.ModuleType("winreg")
    reg.HKEY_CURRENT_USER, reg.KEY_SET_VALUE, reg.REG_SZ = 1, 2, 1

    def open_key(root: int, path: str, *a: object) -> FakeKey:
        assert path in keys
        if refuse:
            raise PermissionError("policy")
        return FakeKey(path)

    def query(key: FakeKey, name: str) -> tuple[Any, int]:
        if name not in keys[key.path]:
            raise FileNotFoundError(name)
        return keys[key.path][name], 1

    def set_value(key: FakeKey, name: str, _r: int, _t: int, value: str) -> None:
        keys[key.path][name] = value

    def delete(key: FakeKey, name: str) -> None:
        if name not in keys[key.path]:
            raise FileNotFoundError(name)
        del keys[key.path][name]

    reg.OpenKey, reg.CreateKeyEx, reg.QueryValueEx = open_key, open_key, query
    reg.SetValueEx, reg.DeleteValue = set_value, delete
    return reg  # type: ignore[no-any-return]


@pytest.fixture
def installed(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    values: dict[str, str] = {"OneDrive": '"C:\\OneDrive.exe"'}
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", r"C:\Program Files\Armrest\Armrest.exe")
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg(values))
    return values


def test_turning_it_on_and_off_writes_the_installers_run_entry(installed: dict[str, str]) -> None:
    assert autostart.supported() and not autostart.enabled()
    assert autostart.set_enabled(True)
    assert installed["Armrest"] == '"C:\\Program Files\\Armrest\\Armrest.exe"'
    assert autostart.enabled()
    assert autostart.set_enabled(False) and not autostart.enabled()
    assert autostart.set_enabled(False)  # already off: fine
    assert installed == {"OneDrive": '"C:\\OneDrive.exe"'}  # other apps' entries untouched


def test_a_refusing_registry_is_reported_not_raised(
    installed: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg(installed, refuse=True))
    assert autostart.set_enabled(True) is False and autostart.enabled() is False


def test_a_source_copy_does_not_offer_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delattr(sys, "frozen", raising=False)
    assert not autostart.supported()
    assert autostart.set_enabled(True) is False and autostart.enabled() is False


def test_the_installer_and_the_app_use_the_same_entry() -> None:
    iss = (Path(__file__).parents[2] / "installer" / "Armrest.iss").read_text(encoding="utf-8")
    assert r"Software\Microsoft\Windows\CurrentVersion\Run" in iss
    assert 'ValueName: "{#AppName}"' in iss and autostart.VALUE_NAME == "Armrest"


def test_an_entry_switched_off_in_task_manager_counts_as_off(
    installed: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Windows keeps the Run entry and notes "disabled" elsewhere: the switch said on, and
    turning it on again changed nothing."""
    approved = {"Armrest": b"\x03" + bytes(11), "OneDrive": b"\x03" + bytes(11)}
    monkeypatch.setitem(sys.modules, "winreg", fake_winreg(installed, approved=approved))
    assert autostart.set_enabled(True) and autostart.enabled()
    assert "Armrest" not in approved and "OneDrive" in approved  # only our own is cleared
    approved["Armrest"] = b"\x03" + bytes(11)
    assert not autostart.enabled()
    approved["Armrest"] = b"\x02" + bytes(11)  # looked at and left on
    assert autostart.enabled()
