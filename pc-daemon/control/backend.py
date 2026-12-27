"""The real ControlBackend: connects the Control Center to the running app's parts."""

from __future__ import annotations

import os
import subprocess
import sys
import webbrowser
from collections.abc import Awaitable, Callable
from pathlib import Path

import lifecycle
from activity import Entry
from build_info import channel, is_packaged, runs_brain_installer
from config import Settings, resource_root, user_config_file
from contracts import DevicePresence, RoomState
from control import diagnostics, settings_file
from control.health import Health, Row, rows
from licensing import LICENSED_DEV, Licence, LicenceManager
from version import __version__


class RuntimeBackend:
    def __init__(
        self,
        *,
        settings: Settings,
        service: object,
        health: Health,
        probe_browser: Callable[[], Awaitable[bool]],
        ensure_browser: Callable[[], Awaitable[bool]] | None,
        cloud: Callable[[], object | None],
        pairing_url: Callable[[], str | None],
        delete_cloud: Callable[[], Awaitable[str | None]] | None,
        log_dir: Path,
    ) -> None:
        from service import CommandService

        assert isinstance(service, CommandService)
        self._service = service
        self._settings = settings
        self._health = health
        self._probe = probe_browser
        self._ensure = ensure_browser
        self._cloud = cloud
        self._pairing_url = pairing_url
        self._delete_cloud = delete_cloud
        self._log_dir = log_dir
        self._last_rows: list[Row] = []
        self.version = __version__
        self.channel: str = channel()
        self.packaged = is_packaged()
        self.config_path = user_config_file()
        # The TV overlay's QR controls (main attaches them once the overlay exists)
        self._qr_toggle: Callable[[], bool] | None = None
        self._qr_reset: Callable[[], Awaitable[object]] | None = None

    def attach_qr(self, toggle: Callable[[], bool], reset: Callable[[], Awaitable[object]]) -> None:
        self._qr_toggle, self._qr_reset = toggle, reset

    # ------------------------------------------------------------------ the remote

    def room(self) -> RoomState:
        return self._service.state.state

    async def press(
        self, action: str, args: dict[str, str | int | float | bool] | None = None
    ) -> str | None:
        """A phone button, from this PC (the owner). Returns why it was refused, else None."""
        return await self._service.local_command(action=action, args=args)

    async def say(self, text: str) -> str | None:
        """A typed command, as the phone's text box sends it."""
        return await self._service.local_command(text=text)

    def activity(self) -> list[Entry]:
        return self._service.activity.entries()

    def clear_activity(self) -> None:
        self._service.activity.clear()

    def has_tv_qr(self) -> bool:
        return self._qr_toggle is not None

    def toggle_qr(self) -> bool:
        return self._qr_toggle() if self._qr_toggle is not None else False

    async def new_qr(self) -> None:
        if self._qr_reset is not None:
            await self._qr_reset()

    # ------------------------------------------------------------------ status

    def _manager(self) -> LicenceManager | None:
        gate = self._service.licence
        return gate if isinstance(gate, LicenceManager) else None

    async def status(self) -> list[Row]:
        lic = self.licence()
        cloud = self._cloud()
        relay = getattr(cloud, "status", None) if cloud is not None else None
        self._health.gemini_key = self._settings.gemini_api_key is not None
        self._health.groq_key = self._settings.groq_api_key is not None
        devices = self._service.state.state.devices
        self._last_rows = rows(
            self._health,
            relay=relay,
            browser_ok=await self._probe(),
            licence_status=lic.status,
            licence_days=lic.days_left,
            licence_source=lic.source,
            phones_online=sum(1 for d in devices if d.online),
            browser_name=browser_label(self._settings.edge_path),
            accessibility=accessibility_state(),
        )
        return self._last_rows

    def devices(self) -> list[DevicePresence]:
        return list(self._service.state.state.devices)

    def revoke(self, device_id: str) -> None:
        self._service.revoke_device(device_id)

    def set_guest(self, device_id: str, guest: bool) -> None:
        self._service.set_role(device_id, "guest" if guest else "owner")

    # ------------------------------------------------------------------ licence

    def licence(self) -> Licence:
        manager = self._manager()
        return manager.current if manager is not None else LICENSED_DEV

    def uses_store(self) -> bool:
        manager = self._manager()
        return manager.uses_store if manager is not None else False

    def enter_key(self, text: str) -> bool:
        manager = self._manager()
        if manager is None or manager.enter_key(text) is None:
            return False
        self._service.state.update(license=manager.state())
        return True

    def buy(self) -> str:
        manager = self._manager()
        return manager.buy() if manager is not None else "This build is always licensed."

    # ------------------------------------------------------------------ actions

    async def open_browser(self) -> bool:
        if self._ensure is None:
            return await self._probe()
        return await self._ensure()

    def allow_accessibility(self) -> bool:
        """A Mac: show macOS's prompt, or open the settings page if it was refused before."""
        from macos.permissions import open_accessibility_settings, request_accessibility

        if request_accessibility():
            return True
        open_accessibility_settings()
        return False

    async def reconnect(self) -> None:
        reconnect = getattr(self._cloud(), "reconnect", None)
        if reconnect is not None:
            await reconnect()

    def brain_setup(self) -> str:
        if not runs_brain_installer():
            model = "phi4-mini"
            return (
                "Install Ollama from ollama.com, then open a terminal and run "
                f'"ollama pull {model}". Or use a free Gemini key instead.'
            )
        script = _brain_script()
        if script is None or sys.platform != "win32":
            return "The setup script is missing: reinstall the app, or use a Gemini key."
        subprocess.Popen(  # noqa: S603 - our own bundled script
            [
                "powershell",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(script),
                "-Pause",
            ],
            creationflags=subprocess.CREATE_NEW_CONSOLE,
        )
        return "The download runs in the new window. It can take a while; you can keep going."

    def pairing_url(self) -> str | None:
        return self._pairing_url()

    def restart(self) -> None:
        lifecycle.request_exit(lifecycle.EXIT_RESTART)

    def autostart(self) -> bool | None:
        """Starts at sign-in? None where the app cannot offer it (a source copy, the Store)."""
        import autostart

        if self.channel == "store" or not autostart.supported():
            return None
        return autostart.enabled()

    def set_autostart(self, on: bool) -> bool:
        import autostart

        return autostart.set_enabled(on)

    async def delete_cloud(self) -> str | None:
        if self._delete_cloud is None:
            return "this PC is not connected to the cloud relay"
        return await self._delete_cloud()

    def diagnostics(self) -> str:
        secrets = [
            s.get_secret_value()
            for s in (
                self._settings.gemini_api_key,
                self._settings.groq_api_key,
                self._settings.elevenlabs_api_key,
                self._settings.license_key,
            )
            if s is not None
        ]
        return diagnostics.build(
            version=self.version,
            channel=self.channel,
            packaged=self.packaged,
            status=self._last_rows,
            settings=settings_file.read_values(self.config_path),
            logs={
                name: diagnostics.tail(self._log_dir / f"{name}.log") for name in ("daemon", "app")
            },
            secrets=secrets,
        )

    def open_url(self, url: str) -> None:
        if url.startswith("file:") and sys.platform == "win32":
            os.startfile(url)  # noqa: S606 - a file we ship
        else:
            webbrowser.open(url)

    def notices_path(self) -> Path | None:
        for candidate in (
            Path(sys.executable).parent / "THIRD_PARTY_NOTICES.txt",
            resource_root() / "installer" / "THIRD_PARTY_NOTICES.txt",
        ):
            if candidate.is_file():
                return candidate
        return None


def _brain_script() -> Path | None:
    for candidate in (
        Path(sys.executable).parent / "setup_brain.ps1",  # next to the installed app
        resource_root() / "scripts" / "setup_brain.ps1",  # a source checkout
    ):
        if candidate.is_file():
            return candidate
    return None


def browser_label(path: Path) -> str:
    """'Google Chrome' on a Mac (from the .app), 'Microsoft Edge' on Windows."""
    if sys.platform == "darwin":
        from macos.browsers import browser_name

        return browser_name(path)
    return "Microsoft Edge"


def accessibility_state() -> bool | None:
    """The Mac's Accessibility permission, live (it can be switched off any time); else None."""
    if sys.platform != "darwin":
        return None
    from macos.permissions import accessibility_trusted

    return accessibility_trusted()
