"""The PC Control Center (plan 5G): settings file, status rows, diagnostics, and the real Qt
window and wizard driven offscreen with a fake backend."""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path

import httpx
import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from activity import ActivityLog, Entry  # noqa: E402
from contracts import DevicePresence, NowPlaying, RoomState  # noqa: E402
from control import diagnostics, settings_file  # noqa: E402
from control.health import LOOK, Health, Row, at_a_glance, rows  # noqa: E402
from control.ui_state import FRESH_ROOM_S, UiState, needs_welcome  # noqa: E402
from licensing import Licence  # noqa: E402

# ----------------------------------------------------------------------------- settings file

ORIGINAL = """# Armrest settings. Lines starting with # are ignored.
ARMREST_RELAY_WS_URL=wss://relay.example/prod
# ARMREST_GEMINI_API_KEY=...      free key
ARMREST_REMOTE_INPUT=true
ARMREST_SOMETHING_ELSE=keep me
"""


def test_saving_changes_only_the_settings_that_changed(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    path.write_text(ORIGINAL, encoding="utf-8")
    changed = settings_file.save(
        path,
        {
            "ARMREST_REMOTE_INPUT": "false",
            "ARMREST_GEMINI_API_KEY": "AIzaSyExample123",
            "ARMREST_SUBTITLE_LANG": "en",
        },
    )
    assert sorted(changed) == [
        "ARMREST_GEMINI_API_KEY",
        "ARMREST_REMOTE_INPUT",
    ]  # "en" is the default
    text = path.read_text(encoding="utf-8")
    assert "# ARMREST_GEMINI_API_KEY=...      free key" in text  # comments survive
    assert "ARMREST_RELAY_WS_URL=wss://relay.example/prod" in text
    assert "ARMREST_SOMETHING_ELSE=keep me" in text
    assert "ARMREST_REMOTE_INPUT=false" in text and "ARMREST_REMOTE_INPUT=true" not in text
    assert settings_file.read_values(path)["ARMREST_GEMINI_API_KEY"] == "AIzaSyExample123"
    assert not list(tmp_path.glob(".config-*"))  # no temp file left behind


def test_emptying_a_setting_removes_it_and_duplicates_collapse(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    path.write_text(
        "ARMREST_GROQ_API_KEY=gsk_old12345\nARMREST_GROQ_API_KEY=gsk_new12345\n", encoding="utf-8"
    )
    assert settings_file.current(path)["ARMREST_GROQ_API_KEY"] == "gsk_new12345"  # last wins
    assert settings_file.save(path, {"ARMREST_GROQ_API_KEY": ""}) == ["ARMREST_GROQ_API_KEY"]
    assert "ARMREST_GROQ_API_KEY" not in path.read_text(encoding="utf-8")


def test_a_file_from_before_the_rename_keeps_its_names(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    path.write_text("CJ_REMOTE_INPUT=true\nCJ_SUBTITLE_LANG=fr\nCJ_RELAY_WS_URL=wss://r\n", "utf-8")
    assert settings_file.current(path)["ARMREST_SUBTITLE_LANG"] == "fr"
    settings_file.save(path, {"ARMREST_REMOTE_INPUT": "false", "ARMREST_UPDATE_CHECK": "false"})
    lines = path.read_text(encoding="utf-8").splitlines()
    # a changed CJ_ line keeps its name (an older app installed over this one still reads it);
    # a setting the file never had is written with the new name
    assert lines == [
        "CJ_REMOTE_INPUT=false",
        "CJ_SUBTITLE_LANG=fr",
        "CJ_RELAY_WS_URL=wss://r",
        "ARMREST_UPDATE_CHECK=false",
    ]


def test_the_armrest_name_wins_over_the_old_one(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    path.write_text("ARMREST_SUBTITLE_LANG=de\nCJ_SUBTITLE_LANG=fr\n", encoding="utf-8")
    assert settings_file.current(path)["ARMREST_SUBTITLE_LANG"] == "de"  # as the app reads it
    settings_file.save(path, {"ARMREST_SUBTITLE_LANG": "es"})
    assert path.read_text(encoding="utf-8") == "ARMREST_SUBTITLE_LANG=es\n"  # one line left


def test_values_with_spaces_are_quoted_and_read_back(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    settings_file.save(path, {"ARMREST_ELEVENLABS_API_KEY": "abc#def123456"})
    assert '"abc#def123456"' in path.read_text(encoding="utf-8")
    assert settings_file.read_values(path)["ARMREST_ELEVENLABS_API_KEY"] == "abc#def123456"


@pytest.mark.parametrize(
    ("name", "value", "ok"),
    [
        ("ARMREST_REMOTE_INPUT", "true", True),
        ("ARMREST_REMOTE_INPUT", "yes", False),
        ("ARMREST_STT_DEVICE", "cuda", True),
        ("ARMREST_STT_DEVICE", "tpu", False),
        ("ARMREST_HUD_BADGE_HIDE_S", "30", True),
        ("ARMREST_HUD_BADGE_HIDE_S", "-1", False),
        ("ARMREST_HUD_BADGE_HIDE_S", "soon", False),
        ("ARMREST_SUBTITLE_LANG", "fr", True),
        ("ARMREST_SUBTITLE_LANG", "French", False),
        ("ARMREST_GEMINI_API_KEY", "AIza12345678", True),
        ("ARMREST_GEMINI_API_KEY", "two words", False),
    ],
)
def test_each_setting_is_validated(name: str, value: str, ok: bool) -> None:
    assert (settings_file.validate(name, value) is None) is ok


def test_bad_values_and_unknown_settings_are_never_written(tmp_path: Path) -> None:
    path = tmp_path / "config.env"
    with pytest.raises(ValueError):
        settings_file.save(path, {"ARMREST_REMOTE_INPUT": "maybe"})
    with pytest.raises(KeyError):
        settings_file.save(
            path, {"ARMREST_RELAY_WS_URL": "wss://evil"}
        )  # not offered in the window
    assert not path.exists()


# ----------------------------------------------------------------------------- status rows


def status(health: Health, **kw: object) -> dict[str, Row]:
    args: dict[str, object] = {
        "relay": "up",
        "browser_ok": True,
        "licence_status": "active",
        "licence_days": None,
        "licence_source": "store",
        "phones_online": 1,
    } | kw
    return {r.name: r for r in rows(health, **args)}  # type: ignore[arg-type]


def test_the_status_page_answers_in_one_line() -> None:
    fine, amber, red = (
        Row(n, t, "") for n, t in (("Voice", "good"), ("Phones", "warn"), ("AI", "bad"))
    )
    assert at_a_glance([fine])[0::2] == ("Everything works", 1.0)
    head, where, light = at_a_glance([fine, amber])
    assert (head, where) == ("One thing needs a look", "See Phones below.")
    head, where, dim = at_a_glance([fine, amber, red])
    assert (head, where) == ("2 things need a look", "See Phones and AI below.")
    assert dim < light < 1.0  # the room is lit as well as the app works
    assert "Needs a look" not in at_a_glance([Row(LOOK, "warn", "x")])[1]


def test_a_healthy_app_is_all_green() -> None:
    health = Health(brain_state="ready", brain_detail="Ready.", speech="ready")
    assert {r.tone for r in status(health).values()} == {"good"}


def test_each_problem_offers_its_fix() -> None:
    got = status(
        Health(brain_state="not_installed", speech="failed"),
        relay="down",
        browser_ok=False,
        licence_status="expired",
        licence_days=0,
        licence_source="trial",
        phones_online=0,
    )
    assert got["Internet"].fix == "reconnect"
    assert got["TV browser"].fix == "open_browser"
    assert got["AI helper"].fix == "brain_key" and "free-form" in got["AI helper"].text
    assert got["Voice"].tone == "bad"
    assert got["Licence"].fix == "buy"
    assert got["Phones"].tone == "warn"


def test_a_gemini_key_counts_as_a_working_brain() -> None:
    got = status(Health(brain_state="not_installed", gemini_key=True))
    assert got["AI helper"].tone == "good"


def test_trial_rows_say_the_days_left() -> None:
    got = status(Health(), licence_status="trial", licence_days=9, licence_source="trial")
    assert got["Licence"].text == "Free trial: 9 days left." and got["Licence"].fix == "enter_key"


# ----------------------------------------------------------------------------- diagnostics


def test_diagnostics_carry_no_secrets_or_private_details(tmp_path: Path) -> None:
    log = tmp_path / "daemon.log"
    log.write_text(
        "INFO opened https://www.netflix.com/watch/81 for C:\\Users\\Jane\\AppData\n"
        "INFO key AIzaSySecretSecret123 used\n",
        encoding="utf-8",
    )
    text = diagnostics.build(
        version="1.0.0",
        channel="store",
        packaged=True,
        status=[Row("TV browser", "good", "Microsoft Edge is ready.")],
        settings={
            "ARMREST_GEMINI_API_KEY": "AIzaSySecretSecret123",
            "ARMREST_REMOTE_INPUT": "true",
        },
        logs={"daemon": diagnostics.tail(log)},
        secrets=["AIzaSySecretSecret123"],
    )
    for leaked in ("AIzaSySecretSecret123", "netflix", "Jane"):
        assert leaked not in text, leaked
    assert "ARMREST_GEMINI_API_KEY: set" in text and "ARMREST_REMOTE_INPUT: true" in text
    assert "[good] TV browser" in text and "version 1.0.0 (store, Store package)" in text


# ----------------------------------------------------------------------------- the wizard rule


def test_the_wizard_shows_on_a_fresh_install_only(tmp_path: Path) -> None:
    state = UiState(tmp_path / "ui.json")
    assert needs_welcome(state, paired_phones=0, room_age_s=30)
    assert not needs_welcome(state, paired_phones=1, room_age_s=30)
    assert not needs_welcome(state, paired_phones=0, room_age_s=FRESH_ROOM_S + 1)  # 0.x user
    state.mark_setup_done()
    assert not needs_welcome(UiState(tmp_path / "ui.json"), paired_phones=0, room_age_s=30)


# ----------------------------------------------------------------------------- local API


async def test_the_window_opens_through_the_local_api_from_this_pc_only(env) -> None:  # type: ignore[no-untyped-def]
    from event_bus import EventBus
    from local_api import create_app
    from service import CommandService
    from timers import TimerService

    service = CommandService(
        room_id="r1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
    )
    app = create_app(service, env.telemetry)
    local = httpx.ASGITransport(app=app, client=("127.0.0.1", 5000))
    async with httpx.AsyncClient(transport=local, base_url="http://127.0.0.1") as c:
        assert (await c.post("/api/ui/open")).status_code == 409  # no window (headless)
        opened: list[str] = []
        service.on_open_ui = opened.append
        assert (await c.post("/api/ui/open?page=Settings")).status_code == 200
        assert (await c.post("/api/ui/open?page=Evil")).status_code == 422
        assert opened == ["Settings"]
    remote = httpx.ASGITransport(app=app, client=("192.168.1.20", 5000))
    async with httpx.AsyncClient(transport=remote, base_url="http://192.168.1.10:8765") as c:
        assert (await c.post("/api/ui/open")).status_code == 403


# ----------------------------------------------------------------------------- the Qt window

pytest.importorskip("PySide6")


class FakeBackend:
    version = "1.0.0"
    channel = "direct"
    packaged = False

    def __init__(self, tmp_path: Path) -> None:
        self.config_path = tmp_path / "config.env"
        self.restarted = 0
        self.revoked: list[str] = []
        self.guests: dict[str, bool] = {}
        self.opened: list[str] = []
        self.lic = Licence("trial", "trial", 5)
        self.room_state = RoomState(
            pc_online=True,
            volume=35,
            now_playing=NowPlaying(
                title="Stranger Things: Chapter One",
                app="Netflix",
                is_playing=True,
                position_s=754,
                duration_s=2940,
            ),
        )
        self.pressed: list[tuple[str, dict[str, str | int | float | bool] | None]] = []
        self.said: list[str] = []
        self.qr_toggles = 0
        self.new_qrs = 0
        self.log = ActivityLog()
        self.phones = [
            DevicePresence(
                device_id="d1", name="Jane's iPhone", online=True, last_seen=time.time()
            ),
            DevicePresence(
                device_id="d2", name="Sam's Pixel", online=False, last_seen=time.time() - 7200
            ),
        ]

    async def status(self) -> list[Row]:
        return [
            Row("TV browser", "bad", "Edge is not running.", "open_browser", "Open the TV browser")
        ]

    def devices(self) -> list[DevicePresence]:
        return [p for p in self.phones if p.device_id not in self.revoked]

    def revoke(self, device_id: str) -> None:
        self.revoked.append(device_id)

    def set_guest(self, device_id: str, guest: bool) -> None:
        self.guests[device_id] = guest

    def licence(self) -> Licence:
        return self.lic

    def uses_store(self) -> bool:
        return False

    def enter_key(self, text: str) -> bool:
        if text != "ARMREST1.good.key":
            return False
        self.lic = Licence("active", "key", holder="Jane")
        return True

    def buy(self) -> str:
        return "The Armrest website is open on the TV."

    async def open_browser(self) -> bool:
        return True

    async def reconnect(self) -> None:
        return None

    def brain_setup(self) -> str:
        return "The download runs in the new window."

    def pairing_url(self) -> str | None:
        return "https://armrest-app.pages.dev/?room=room-abcdef123&secret=abcdefghijklmnop"

    def restart(self) -> None:
        self.restarted += 1

    autostart_on: bool | None = None  # None: not offered (a source copy)
    autostart_allowed = True

    def autostart(self) -> bool | None:
        return self.autostart_on

    def set_autostart(self, on: bool) -> bool:
        if not self.autostart_allowed:
            return False
        self.autostart_on = on
        return True

    async def delete_cloud(self) -> str | None:
        return None

    def diagnostics(self) -> str:
        return "Armrest diagnostics\n"

    def open_url(self, url: str) -> None:
        self.opened.append(url)

    def notices_path(self) -> Path | None:
        return None

    # the remote and activity (0.9.0)
    def room(self) -> RoomState:
        return self.room_state

    async def press(
        self, action: str, args: dict[str, str | int | float | bool] | None = None
    ) -> str | None:
        self.pressed.append((action, args))
        return None

    async def say(self, text: str) -> str | None:
        self.said.append(text)
        return None if text.strip() else "Type what the TV should do"

    def activity(self) -> list[Entry]:
        return self.log.entries()

    def clear_activity(self) -> None:
        self.log.clear()

    def has_tv_qr(self) -> bool:
        return True

    def toggle_qr(self) -> bool:
        self.qr_toggles += 1
        return True

    async def new_qr(self) -> None:
        self.new_qrs += 1


@pytest.fixture(scope="module")
def qapp():  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QApplication

    return QApplication.instance() or QApplication([])


@pytest.mark.gui
def test_a_language_set_by_hand_stays_the_choice(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.config_path.write_text("ARMREST_SUBTITLE_LANG=pl\n", encoding="utf-8")
    window = ControlWindow(backend)
    assert window.form_values()["ARMREST_SUBTITLE_LANG"] == "pl" and not window.settings_changed()
    assert settings_file.validate("ARMREST_SUBTITLE_LANG", "pl") is None


def test_settings_page_saves_the_form_and_restarts(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QCheckBox, QComboBox, QLineEdit

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    remote = window.inputs["ARMREST_REMOTE_INPUT"]
    assert isinstance(remote, QCheckBox) and remote.isChecked()
    remote.setChecked(False)
    lang = window.inputs["ARMREST_SUBTITLE_LANG"]
    assert isinstance(lang, QComboBox) and lang.currentText() == "English"
    key = window.inputs["ARMREST_GEMINI_API_KEY"]
    assert isinstance(key, QLineEdit)
    key.setText("two words")
    assert window.save_settings(restart=False) == []  # a bad value blocks the save
    assert window.errors["ARMREST_GEMINI_API_KEY"].text() and not backend.config_path.exists()
    key.setText("")
    lang.setCurrentIndex(lang.findText("French"))
    assert sorted(window.save_settings(restart=False)) == [
        "ARMREST_REMOTE_INPUT",
        "ARMREST_SUBTITLE_LANG",
    ]
    values = settings_file.read_values(backend.config_path)
    assert values == {"ARMREST_REMOTE_INPUT": "false", "ARMREST_SUBTITLE_LANG": "fr"}
    assert window.save_settings(restart=False) == []  # nothing changed the second time


@pytest.mark.gui
def test_phones_page_lists_and_removes_phones(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.open_page("Phones")
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Jane's iPhone" in texts and "Connected now" in texts and "Last seen 2 h ago" in texts
    from PySide6.QtWidgets import QPushButton

    changes = [b for b in window.findChildren(QPushButton) if b.text().startswith("Make ")]
    assert [b.text() for b in changes] == ["Make guest", "Make guest"]
    assert "Owner" in texts
    changes[0].click()
    assert backend.guests == {"d1": True}  # Jane's iPhone (online, listed first)
    backend.phones[1] = backend.phones[1].model_copy(update={"role": "guest"})
    window.refresh()
    assert changes[1].text() == "Make owner"
    changes[1].click()
    assert backend.guests == {"d1": True, "d2": False}
    window.remove_phone("d2", "Sam's Pixel", confirm=False)
    assert backend.revoked == ["d2"]
    window.hide()


@pytest.mark.gui
def test_licence_page_activates_a_key(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.show_licence()
    assert "5 days left" in window._licence_text.text() and not window.buy_button.isHidden()
    window.key_input.setText("nope")
    assert not window.activate_key()
    window.key_input.setText("ARMREST1.good.key")
    assert window.activate_key()
    assert "licensed to Jane" in window._licence_text.text() and window.buy_button.isHidden()


@pytest.mark.gui
async def test_status_page_draws_rows_and_routes_fixes(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QPushButton

    from control.window import PAGES, ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.show_status(await backend.status())
    labels = [b.text() for b in window.findChildren(QPushButton)]
    assert "Open the TV browser" in labels
    window.run_fix("buy")
    assert window.stack.currentIndex() == PAGES.index("Licence")
    window.hide()


@pytest.mark.gui
def test_help_page_saves_diagnostics(qapp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    path = window.save_diagnostics()
    assert path.parent == tmp_path and path.read_text(encoding="utf-8").startswith("Armrest")


@pytest.mark.gui
def test_the_store_build_hides_the_update_notice_setting(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.channel = "store"
    assert "ARMREST_UPDATE_CHECK" not in ControlWindow(backend).inputs


@pytest.mark.gui
def test_set_up_later_on_a_mac_does_not_choose_for_you(
    qapp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:  # type: ignore[no-untyped-def]
    """Starting at login is ticked on the second page: leaving on the first never showed it."""
    from control import wizard as wizard_mod
    from macos import login_item, permissions

    asked: list[bool] = []
    monkeypatch.setattr(wizard_mod.sys, "platform", "darwin")
    monkeypatch.setattr(wizard_mod, "_browser", lambda: "Microsoft Edge")
    monkeypatch.setattr(permissions, "accessibility_trusted", lambda: True)
    monkeypatch.setattr(login_item, "set_enabled", asked.append)
    for visit in (False, True):
        wizard = wizard_mod.WelcomeWizard(FakeBackend(tmp_path), on_finished=lambda: None)
        wizard.show()
        if visit:
            wizard.next()
        wizard.finish_setup()
        wizard.close()
        assert asked == ([True] if visit else [])


def test_the_wizard_saves_the_choices_and_marks_setup_done(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.wizard import WelcomeWizard

    backend = FakeBackend(tmp_path)
    state = UiState(tmp_path / "ui.json")
    wizard = WelcomeWizard(backend, on_finished=state.mark_setup_done)
    steps = [wizard.page(i).findChild(QLabel, "step").text() for i in wizard.pageIds()]
    assert steps == [f"Step {n} of {len(steps)}" for n in range(1, len(steps) + 1)]
    wizard.use_gemini.setChecked(True)
    wizard.gemini_key.setText("AIzaSyExample123")
    wizard.crash_reports.setChecked(True)
    from PySide6.QtWidgets import QWizard

    last = wizard.button(QWizard.WizardButton.FinishButton)
    assert last.text() == "Pair later" and not last.property("lead")  # nothing is finished yet
    drawn = wizard.qr.pixmap().toImage()
    backend.pairing_url = lambda: "http://192.168.1.20:8765/?room=r&secret=new"  # type: ignore[method-assign]
    assert not wizard.check_paired()
    assert wizard.qr.pixmap().toImage() != drawn  # the code of now, not of when it opened
    backend.phones.append(
        DevicePresence(device_id="d3", name="Ana's phone", online=True, last_seen=time.time())
    )
    assert wizard.check_paired() and "Try it" in wizard.pair_note.text()
    said = wizard.page(wizard.pageIds()[-1]).findChild(QLabel, "subtitle").text()
    assert said == "Ana's phone is now a remote for this PC."
    assert last.text() == "Finish" and last.property("lead")
    done = wizard.page(wizard.pageIds()[-1])
    assert done.findChild(QLabel, "title").text() == "You're all set"  # no longer "Scan the code"
    assert "Ana's phone" in done.findChild(QLabel, "subtitle").text()
    changed = wizard.finish_setup()
    assert sorted(changed) == ["ARMREST_CRASH_REPORTS", "ARMREST_GEMINI_API_KEY"]
    assert state.setup_done
    assert settings_file.read_values(backend.config_path)["ARMREST_CRASH_REPORTS"] == "true"


@pytest.mark.gui
def test_the_wizard_never_saves_a_malformed_key(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.wizard import WelcomeWizard

    backend = FakeBackend(tmp_path)
    wizard = WelcomeWizard(backend, on_finished=lambda: None)
    wizard.use_gemini.setChecked(True)
    wizard.gemini_key.setText("oops")
    assert "ARMREST_GEMINI_API_KEY" not in wizard.choices()


@pytest.mark.gui
def test_the_remote_draws_cover_art_when_nothing_plays_at_first(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.room_state = RoomState(pc_online=True, volume=35, now_playing=None)
    window = ControlWindow(backend)
    window.open_page()
    assert not window._cover.pixmap().isNull()  # not an empty hole beside "Nothing playing"
    netflix = window._cover.pixmap().toImage()
    backend.room_state = RoomState(
        pc_online=True, now_playing=NowPlaying(title="Nothing playing", app="Spotify")
    )
    window.show_remote()  # same title, new app: the art follows the app
    assert window._cover.pixmap().toImage() != netflix


@pytest.mark.gui
def test_the_status_page_says_it_is_checking_until_the_rows_arrive(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.window import ControlWindow

    window = ControlWindow(FakeBackend(tmp_path))
    window.open_page("Status")  # no event loop here, so the check never returns
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Checking this PC\u2026" in texts


@pytest.mark.gui
def test_the_remote_page_shows_the_tv_and_sends_buttons(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.open_page()  # the remote is the first page
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Stranger Things: Chapter One" in texts and "Netflix \u00b7 Playing" in texts
    assert "12:34" in texts and "49:00" in texts
    assert window._volume.value() == 35

    async def go() -> None:
        window.press("next")
        window.ask_input.setText("Spanish subtitles")
        window.ask()
        await asyncio.sleep(0.05)

    asyncio.run(go())
    assert backend.pressed == [("next", None)] and backend.said == ["Spanish subtitles"]
    assert window.ask_input.text() == ""  # sent
    backend.room_state = backend.room_state.model_copy(update={"now_playing": None, "muted": True})
    window.show_remote()
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Nothing playing" in texts and not window._seek.isEnabled()
    window.hide()


@pytest.mark.gui
def test_the_activity_page_lists_what_phones_did(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.log.started("a", "Jane's iPhone", "button", "skip_ad", None)
    backend.log.finished("a", False, "", "no_media", 410)
    window = ControlWindow(backend)
    window.open_page("Activity")
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Skip ad" in texts and "Failed: nothing was playing" in texts
    assert any(t.startswith("Jane's iPhone \u00b7 just now \u00b7 0.4 s") for t in texts)
    window.clear_activity()
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert any(t.startswith("Nothing yet.") for t in texts)
    window.hide()


@pytest.mark.gui
def test_a_new_qr_code_from_the_phones_page(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.open_page("Phones")

    async def go() -> None:
        window.new_qr(confirm=False)
        await asyncio.sleep(0.05)

    asyncio.run(go())
    assert backend.new_qrs == 1
    window._qr_on_tv.click()
    assert backend.qr_toggles == 1
    window.hide()


@pytest.mark.gui
def test_start_with_windows_is_a_switch_in_settings(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    assert ControlWindow(FakeBackend(tmp_path)).autostart is None  # a source copy: not offered
    backend = FakeBackend(tmp_path)
    backend.autostart_on = True
    window = ControlWindow(backend)
    assert window.autostart is not None and window.autostart.isChecked()
    window.autostart.setChecked(False)
    assert backend.autostart_on is False and backend.restarted == 0  # at once, no restart


@pytest.mark.gui
def test_a_refused_start_with_windows_change_shows_what_is_really_set(
    qapp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QMessageBox

    from control.window import ControlWindow

    warned: list[str] = []
    monkeypatch.setattr(QMessageBox, "warning", lambda *a, **k: warned.append(a[2]))
    backend = FakeBackend(tmp_path)
    backend.autostart_on, backend.autostart_allowed = False, False
    window = ControlWindow(backend)
    assert window.autostart is not None
    window.autostart.setChecked(True)
    assert not window.autostart.isChecked() and warned


@pytest.mark.gui
def test_leaving_settings_with_changes_asks_first(
    qapp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QCheckBox, QMessageBox

    from control.window import ControlWindow

    answers: list[QMessageBox.StandardButton] = []
    asked: list[str] = []

    def question(*a, **k):  # type: ignore[no-untyped-def]
        asked.append(a[2])
        return answers.pop(0)

    monkeypatch.setattr(QMessageBox, "question", question)
    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.open_page("Settings")
    window.open_page("Phones")  # nothing changed: no question
    assert asked == [] and window.stack.currentIndex() == 3
    window.open_page("Settings")
    box = next(w for w in window.inputs.values() if isinstance(w, QCheckBox))
    box.setChecked(not box.isChecked())

    answers.append(QMessageBox.StandardButton.Cancel)
    window.open_page("Phones")
    assert len(asked) == 1 and window.nav.currentRow() == 4 and window.stack.currentIndex() == 4

    answers.append(QMessageBox.StandardButton.Discard)
    window.open_page("Phones")
    assert window.stack.currentIndex() == 3 and not window.settings_changed()
    assert backend.restarted == 0 and not backend.config_path.exists()

    window.open_page("Settings")
    box.setChecked(not box.isChecked())
    answers.append(QMessageBox.StandardButton.Save)
    window.close()  # closing the window asks too
    assert len(asked) == 3 and backend.config_path.exists() and not window.isVisible()

    window.open_page("Settings")
    box.setChecked(not box.isChecked())
    window.quitting = True  # the app quitting never asks
    window.close()
    assert len(asked) == 3


@pytest.mark.gui
def test_the_window_comes_back_where_it_was_left(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.center import ControlCenter

    state = UiState(tmp_path / "ui.json")
    center = ControlCenter(FakeBackend(tmp_path), state)
    center.open()
    assert center.window is not None
    center.window.setGeometry(4, 8, 790, 560)  # the test screen is 800x600
    center.window.close()
    assert state.window_geometry
    again = ControlCenter(FakeBackend(tmp_path), UiState(tmp_path / "ui.json"))
    again.open()
    assert again.window is not None and again.window.size().width() == 790
    again.window.hide()


def test_ui_state_ignores_a_broken_saved_window_place(tmp_path: Path) -> None:
    (tmp_path / "ui.json").write_text('{"window_geometry": "%%%", "setup_done": true}', "utf-8")
    state = UiState(tmp_path / "ui.json")
    assert state.window_geometry is None and state.setup_done
    state.mark_update_notified("1.2.3")
    assert UiState(tmp_path / "ui.json").update_notified == "1.2.3" and state.setup_done


def test_a_new_version_is_announced_once(tmp_path: Path) -> None:
    from types import SimpleNamespace

    import main as daemon_main
    from control.center import ControlCenter

    told: list[tuple[str, str]] = []
    backend = FakeBackend(tmp_path)
    center = ControlCenter(backend, UiState(tmp_path / "ui.json"))
    tray = SimpleNamespace(notify=lambda title, text, click: told.append((title, text)) or click())
    rt = SimpleNamespace(tray=tray, control=center)
    daemon_main.notify_update(rt, None)
    daemon_main.notify_update(rt, "9.9.9")
    daemon_main.notify_update(rt, "9.9.9")  # the next day's check: already said
    assert [t for t, _ in told] == ["Armrest 9.9.9 is out"]
    assert backend.opened and "releases" in backend.opened[0]  # the click opens the download
    daemon_main.notify_update(SimpleNamespace(tray=None, control=center), "10.0.0")  # no tray yet
    assert center.ui_state.update_notified == "9.9.9"  # so it is still said later


@pytest.mark.gui
def test_the_sliders_work_from_the_keyboard_and_by_clicking_the_track(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtCore import QPoint, Qt
    from PySide6.QtTest import QTest

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    window.open_page()
    sent: list[tuple[str, dict[str, object] | None]] = []
    window.press = lambda action, args=None: sent.append((action, args))  # type: ignore
    volume = window._volume
    QTest.keyClick(volume, Qt.Key.Key_Right)
    QTest.keyClick(volume, Qt.Key.Key_Right)
    window.show_remote()  # the room still says 35: the choice must not jump back
    assert volume.value() > 35
    QTest.qWait(400)
    assert sent == [("volume_set", {"level": volume.value()})]  # once, not per key press
    sent.clear()
    QTest.mouseClick(volume, Qt.MouseButton.LeftButton, pos=QPoint(volume.width() - 2, 8))
    assert sent == [("volume_set", {"level": 100})]
    sent.clear()
    QTest.mouseClick(
        window._seek, Qt.MouseButton.LeftButton, pos=QPoint(window._seek.width() // 2, 8)
    )
    assert sent[0][0] == "seek_to" and abs(sent[0][1]["position_s"] - 1470) < 40  # type: ignore
    sent.clear()
    backend.room_state = backend.room_state.model_copy(update={"volume": 60})
    window._volume.release_hold()
    window.show_remote()  # the PC changing it is not the user choosing it
    QTest.qWait(400)
    assert window._volume.value() == 60 and sent == []
    window.hide()


@pytest.mark.gui
def test_a_refusal_stays_until_there_is_newer_news(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.log.started("a", "This PC", "text", None, "play lofi")
    backend.log.finished("a", True, "Playing lofi", "", 900)
    window = ControlWindow(backend)
    window.show_remote()
    assert "Playing lofi" in window._ask_note.text()
    window._ask_note.setText("Your trial has ended.")
    window.show_remote()  # one second later
    assert window._ask_note.text() == "Your trial has ended."
    backend.log.started("b", "This PC", "text", None, "louder")
    window.show_remote()
    assert "louder" in window._ask_note.text()


@pytest.mark.gui
async def test_a_refresh_keeps_the_focus_and_the_widgets(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QPushButton

    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    window = ControlWindow(backend)
    rows = await backend.status()
    window.show_status(rows)
    fix = [b for b in window.findChildren(QPushButton) if b.text() == "Open the TV browser"]
    window.show_status(await backend.status())
    assert [b for b in window.findChildren(QPushButton) if b.text() == fix[0].text()] == fix

    window.open_page("Phones")
    box = [b for b in window.findChildren(QPushButton) if b.text() == "Make guest"][0]
    box.setFocus()
    backend.phones[0] = backend.phones[0].model_copy(update={"role": "guest"})
    window.refresh()
    assert box.text() == "Make owner" and window.focusWidget() is box  # shown in place
    assert backend.guests == {}  # and not taken for the user pressing it
    backend.phones.append(DevicePresence(device_id="d3", name="Ana", online=True, last_seen=1.0))
    window.refresh()
    focused = window.focusWidget()
    assert focused is not None and focused.property("keep") == "guest:d1"  # the same phone's box
    window.hide()


@pytest.mark.gui
def test_an_action_that_fails_says_so(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QLabel

    from control.window import ControlWindow

    class Broken(FakeBackend):
        async def delete_cloud(self) -> str | None:
            raise RuntimeError("no network")

        async def status(self) -> list[Row]:
            raise RuntimeError("boom")

        async def press(self, action: str, args: object = None) -> str | None:
            raise RuntimeError("boom")

        async def new_qr(self) -> None:
            raise RuntimeError("boom")

    window = ControlWindow(Broken(tmp_path))

    async def go() -> None:
        window.delete_cloud(confirm=False)
        window.open_page("Status")
        window.press("next")
        window.new_qr(confirm=False)
        await asyncio.sleep(0.05)

    asyncio.run(go())
    assert "Could not delete" in window._help_note.text()
    assert "didn't work" in window._ask_note.text() and "didn't work" in window._phones_note.text()
    texts = [w.text() for w in window.findChildren(QLabel)]
    assert "Checking this PC\u2026" not in texts
    assert any(t.startswith("Couldn't check this PC") for t in texts)
    window.hide()


@pytest.mark.gui
def test_every_control_has_a_name_for_screen_readers(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtWidgets import QAbstractButton, QAbstractSlider, QLineEdit, QScrollBar

    from control.window import ControlWindow

    window = ControlWindow(FakeBackend(tmp_path))
    window.open_page("Phones")
    for button in window.findChildren(QAbstractButton):
        name = button.accessibleName() or button.text()
        assert any(c.isascii() and c.isalpha() for c in name), button.objectName()
    for widget in (*window.findChildren(QAbstractSlider), *window.inputs.values()):
        assert isinstance(widget, QScrollBar) or widget.accessibleName(), widget
    for edit in (window.ask_input, window.key_input):
        assert isinstance(edit, QLineEdit) and edit.accessibleName()
    window.hide()


@pytest.mark.gui
def test_scrolling_the_page_does_not_change_a_setting(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtCore import QPoint, QPointF, Qt
    from PySide6.QtGui import QWheelEvent
    from PySide6.QtWidgets import QApplication

    from control.window import ControlWindow

    window = ControlWindow(FakeBackend(tmp_path))
    window.open_page("Settings")
    before = window.form_values()
    for widget in window.inputs.values():
        QApplication.sendEvent(
            widget,
            QWheelEvent(
                QPointF(5, 5),
                QPointF(5, 5),
                QPoint(0, -120),
                QPoint(0, -120),
                Qt.MouseButton.NoButton,
                Qt.KeyboardModifier.NoModifier,
                Qt.ScrollPhase.NoScrollPhase,
                False,
            ),
        )
    assert window.form_values() == before
    window.hide()


@pytest.mark.gui
def test_saving_while_the_tv_is_off_keeps_its_screen(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.config_path.write_text("ARMREST_HUD_SCREEN_INDEX=7\n", encoding="utf-8")
    window = ControlWindow(backend)
    window.open_page("Settings")
    assert "not connected" in window.inputs["ARMREST_HUD_SCREEN_INDEX"].currentText()
    lang = window.inputs["ARMREST_SUBTITLE_LANG"]
    lang.setCurrentIndex(lang.findText("French"))
    assert window.save_settings(restart=False) == ["ARMREST_SUBTITLE_LANG"]
    window.discard_settings()
    assert window.form_values()["ARMREST_HUD_SCREEN_INDEX"] == "7"


@pytest.mark.gui
def test_the_wizard_says_so_when_the_gemini_key_is_missing_or_cut_short(  # type: ignore[no-untyped-def]
    qapp, tmp_path: Path
) -> None:
    from control.wizard import WelcomeWizard

    wizard = WelcomeWizard(FakeBackend(tmp_path), on_finished=lambda: None)
    wizard.show()
    while wizard.currentPage() is not wizard._brain_page:
        wizard.next()
    wizard.use_gemini.setChecked(True)
    for key in ("", "oops"):
        wizard.gemini_key.setText(key)
        wizard.next()
        assert wizard.currentPage() is wizard._brain_page
        assert wizard.key_problem.isVisible() and wizard.key_problem.text()
    wizard.use_none.click()
    assert not wizard.key_problem.isVisible()
    wizard.next()
    assert wizard.currentPage() is not wizard._brain_page
    wizard._pair_timer.stop()
    wizard.hide()


@pytest.mark.gui
def test_a_wrong_number_in_the_settings_file_does_not_keep_the_window_shut(  # type: ignore[no-untyped-def]
    qapp, tmp_path: Path
) -> None:
    from control.window import ControlWindow

    backend = FakeBackend(tmp_path)
    backend.config_path.write_text(
        "ARMREST_HUD_SCREEN_INDEX=tv\nARMREST_HUD_BADGE_HIDE_S=never\n", encoding="utf-8"
    )
    window = ControlWindow(backend)
    values = window.form_values()
    assert values["ARMREST_HUD_SCREEN_INDEX"] == "0"
    assert values["ARMREST_HUD_BADGE_HIDE_S"].isdigit()


@pytest.mark.gui
def test_a_file_windows_will_not_write_is_said_and_the_diagnostics_still_copied(  # type: ignore[no-untyped-def]
    qapp, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from PySide6.QtGui import QGuiApplication

    from control.window import ControlWindow

    def denied(*_a: object, **_k: object) -> None:
        raise PermissionError(13, "Permission denied")

    window = ControlWindow(FakeBackend(tmp_path))
    monkeypatch.setattr(settings_file, "save", denied)
    assert window.save_settings(restart=False) == []
    assert "would not let" in window.saved_note.text()
    monkeypatch.setattr(Path, "write_text", denied)
    window.save_diagnostics()
    assert "copied" in window._help_note.text()
    assert QGuiApplication.clipboard().text() == window.backend.diagnostics()


def test_words_from_a_page_or_a_guest_are_never_read_as_html(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    """A title like <img src="//host/x"> would make Qt open that address (and sign in to it)."""
    from PySide6.QtCore import Qt

    from control.window import _label
    from control.wizard import _text

    for label in (_label("<img src='//host/x'>"), _text("<b>phone</b>")):
        assert label.textFormat() == Qt.TextFormat.PlainText


def test_settings_written_by_hand_as_yes_or_1_stay_on(tmp_path: Path) -> None:
    from control import settings_file

    path = tmp_path / "config.env"
    path.write_text("ARMREST_REMOTE_INPUT=1\nARMREST_CRASH_REPORTS=Yes\n", encoding="utf-8")
    shown = settings_file.current(path)
    assert shown["ARMREST_REMOTE_INPUT"] == shown["ARMREST_CRASH_REPORTS"] == "true"
    assert settings_file.save(path, shown) == []  # nothing was changed, so nothing is written


@pytest.mark.gui
def test_a_pasted_key_is_used_without_choosing_googles_ai_first(qapp, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from PySide6.QtTest import QTest

    from control.wizard import WelcomeWizard

    wizard = WelcomeWizard(FakeBackend(tmp_path), on_finished=lambda: None)
    assert wizard.use_none.isChecked()
    QTest.keyClicks(wizard.gemini_key, "AIzaSyExample123")
    assert wizard.use_gemini.isChecked()
    assert wizard.choices()["ARMREST_GEMINI_API_KEY"] == "AIzaSyExample123"
    wizard._pair_timer.stop()


@pytest.mark.gui
def test_the_setups_room_lights_up_step_by_step(qapp: object, tmp_path: Path) -> None:
    from control.room import DIM, lights
    from control.wizard import WelcomeWizard

    assert lights(0.0) == {"lamp": DIM, "tv": DIM, "phone": DIM}
    assert lights(1.0) == pytest.approx({"lamp": 1.0, "tv": 1.0, "phone": 1.0})
    backend = FakeBackend(tmp_path)
    wizard = WelcomeWizard(backend, on_finished=lambda: None)
    wizard.restart()
    seen = [lights(wizard.room._done)]
    for _ in wizard.pageIds()[1:]:
        wizard.next()
        seen.append(lights(wizard.room._done))
    assert seen[0]["lamp"] == pytest.approx(1.0) and seen[0]["tv"] == DIM
    assert seen[-1]["tv"] == pytest.approx(1.0)
    assert all(step["phone"] == DIM for step in seen)  # that light is for a phone that paired
    wizard.close()


def test_a_screen_is_called_something_a_person_knows(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from control import qt_common

    panel = SimpleNamespace(name=lambda: "NE160QDM-NZ5")
    tv, code = (
        SimpleNamespace(name=lambda: "LG TV"),
        SimpleNamespace(name=lambda: "\\\\.\\DISPLAY2"),
    )
    monkeypatch.setattr(qt_common.QGuiApplication, "primaryScreen", lambda: panel)
    names = [qt_common.screen_name(i, s) for i, s in enumerate((panel, tv, code))]  # type: ignore[arg-type]
    assert names == ["Screen 1 (main)", "Screen 2: LG TV", "Screen 3"]


def test_the_last_button_ends_in_one_place_on_every_step(tmp_path: Path) -> None:
    from PySide6.QtWidgets import QApplication, QWizard

    from control.wizard import WelcomeWizard

    app = QApplication.instance() or QApplication([])
    wizard = WelcomeWizard(FakeBackend(tmp_path), on_finished=lambda: None)
    wizard.show()
    ends = set()
    for _ in wizard.pageIds():
        app.processEvents()
        buttons = (QWizard.WizardButton.NextButton, QWizard.WizardButton.FinishButton)
        shown = [wizard.button(b) for b in buttons if wizard.button(b).isVisible()]
        assert len(shown) == 1
        assert shown[0].property("last") is True
        ends.add(shown[0].geometry().right())
        wizard.next()
    wizard.close()
    wizard.deleteLater()
    app.processEvents()
    assert len(ends) == 1
