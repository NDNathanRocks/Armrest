"""Daemon entrypoint: wires the agent, command service, local API and watchdog.

python pc-daemon/main.py --dry-run     # fakes for Edge/OS/LLM; safe on any machine
python pc-daemon/main.py               # real Edge + Windows control
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import secrets
import sys
import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

import uvicorn

import crash_reports
import datafiles
import lan_port
import lifecycle
from agent.graph import AgentDeps, AgentRunner
from agent.memory import ConversationMemory
from bookmarks import BookmarkStore
from brand import APP_NAME, qr_base_url
from browser_prefs import BrowserPrefs
from build_info import (
    allows_hobby_services,
    channel,
    edge_profile_dir,
    is_packaged,
    package_family_name,
    shows_update_notice,
)
from capabilities import desktop_agent
from cloud_relay_client import CloudRelayClient
from command_queue import CommandRequest
from config import (
    Settings,
    env_value,
    get_settings,
    init_dpi_awareness,
    resource_root,
    settings_problems,
)
from contracts import Bookmark, BrowserState, TimerInfo, VoiceState, new_id
from control.health import Health
from event_bus import EventBus
from executors.base import ActionResult, Browser, OSController, Screen
from executors.fakes import FakeMediaApps, FakeOS, FakeScreen, PracticeBrowser
from executors.subtitles import SubtitleController
from executors.video_fullscreener import VideoFullscreener
from executors.vision_grounding import VisionGrounder
from hud.qr import detect_lan_ip
from hud.viewmodel import HudViewModel
from lan_auth import LanAuth
from licensing import Licence, LicenceFile, LicenceManager, is_preview
from llm.base import TextLLM, VisionLLM
from llm.fake import DryRunRouter
from local_api import create_app
from pair_codes import PairCodes
from platform_layer import platform_media_apps, platform_os
from roles import RoleStore
from room import RoomStore
from service import AT_THE_PC, SLEEP_TIMER, CommandService
from shared_buttons import SharedButtonStore
from stt_engine import STTEngine, build_stt_engine
from telemetry import Telemetry
from timers import TimerService
from usage_report import WifiUsage
from version import __version__
from voice import VoicePrefsStore, VoiceService
from wake import watch_for_wake
from watchdog import EdgeWatchdog, make_edge_launcher, make_http_probe

if TYPE_CHECKING:
    from control.center import ControlCenter

log = logging.getLogger("armrest")
PWA_DIST = resource_root() / "web-remote" / "dist"
# On Quit, a phone's open event stream gets this long to end before it is cut: uvicorn otherwise
# waits for every open response, and /events never ends by itself (Quit used to hang forever).
SHUTDOWN_GRACE_S = 2  # whole seconds: uvicorn takes an int
STEP_TIMEOUT_S = 3.0  # each clean-up step on the way out; a stuck one is logged and skipped


@dataclass
class Runtime:
    service: CommandService
    telemetry: Telemetry
    watchdog: EdgeWatchdog | None
    room_id: str
    room_store: RoomStore | None = None  # None in --dry-run (no identity on disk)
    bus: EventBus | None = None
    deps: AgentDeps | None = None
    stt: STTEngine | None = None
    cloud: CloudRelayClient | None = None
    tray: object | None = None
    health: Health = field(default_factory=Health)  # what the Control Center's Status page shows
    control: object | None = None  # the Control Center (keeps its windows alive)
    pair_codes: PairCodes = field(default_factory=PairCodes)  # the short code under the QR

    async def woke(self) -> None:
        if self.deps is not None and self.deps.timers is not None:
            self.deps.timers.woke()
        if self.cloud is not None:
            await self.cloud.reconnect()


def build_llms(settings: Settings) -> tuple[TextLLM, VisionLLM]:
    """Text router and screen-reading model, preferred provider first, the others as fallback.

    Text: Gemini, then Groq, then this PC (Groq first with ``router_provider=groq``; this PC
    only with ``ollama``). The screen reader: Gemini, then the local vision model (Groq is text
    only here).
    """
    from hardware import text_model
    from llm.fallback import FallbackLLM
    from llm.gemini import GeminiClient
    from llm.groq import GroqClient
    from llm.ollama import OllamaClient

    local_text = OllamaClient(settings.ollama_url, text_model(settings.ollama_text_model))
    local_vlm = OllamaClient(settings.ollama_url, settings.ollama_vlm_model, timeout_s=90.0)
    groq = (
        GroqClient(settings.groq_api_key.get_secret_value(), settings.groq_text_model)
        if settings.groq_api_key is not None
        else None
    )
    gemini = (
        # with Groq behind it, retry a rate limit once instead of waiting 7 s for Gemini
        GeminiClient(settings.gemini_api_key.get_secret_value(), max_attempts=2 if groq else 3)
        if settings.gemini_api_key is not None
        else None
    )
    if settings.router_provider == "ollama":  # commands stay on this PC
        text: list[TextLLM] = [local_text]
    elif settings.router_provider == "groq":
        text = [p for p in (groq, gemini) if p is not None] + [local_text]
    else:
        text = [p for p in (gemini, groq) if p is not None] + [local_text]
    vision: list[VisionLLM] = [gemini, local_vlm] if gemini is not None else [local_vlm]
    return (
        text[0] if len(text) == 1 else FallbackLLM(text),
        vision[0] if len(vision) == 1 else FallbackLLM(vision),
    )


async def prepare_brain(settings: Settings, health: Health | None = None) -> None:
    """Make the local model ready in the background and say plainly if it cannot be."""
    from brain import prepare_ollama
    from hardware import text_model

    health = health or Health()
    health.gemini_key = settings.gemini_api_key is not None
    health.groq_key = settings.groq_api_key is not None
    try:
        status = await prepare_ollama(settings.ollama_url, text_model(settings.ollama_text_model))
    except Exception:  # a warm-up must never take the daemon down
        log.warning("brain warm-up failed", exc_info=True)
        health.brain_state, health.brain_detail = "not_running", "The AI did not start."
        return
    health.brain_state = status.state
    health.brain_detail = f"Ready ({status.detail})." if status.usable else status.detail
    if status.usable:
        log.info("brain ready: %s", status.detail)
    elif settings.gemini_api_key is not None or settings.groq_api_key is not None:
        log.info("local brain unavailable (%s); using the cloud key", status.state)
    else:
        log.warning(
            "brain %s (%s): free-form commands will not work until you run Set up AI brain "
            "or add ARMREST_GEMINI_API_KEY",
            status.state,
            status.detail,
        )


def build_voice(settings: Settings, *, on_change: Callable[[VoiceState], None]) -> VoiceService:
    """Spoken replies: ElevenLabs if a key is set, else (source builds only) Edge neural voices,
    else Windows."""
    from voice.player import system_player
    from voice.tts import (
        EdgeProvider,
        ElevenLabsProvider,
        TtsEngine,
        TtsProvider,
        UsageLedger,
        WindowsProvider,
    )

    providers: list[TtsProvider] = []
    if settings.elevenlabs_api_key is not None:
        ledger = UsageLedger(settings.voice_file.with_name("elevenlabs-usage.json"))
        providers.append(
            ElevenLabsProvider(
                settings.elevenlabs_api_key.get_secret_value(),
                ledger,
                monthly_chars=settings.elevenlabs_monthly_chars,
            )
        )
    if allows_hobby_services():  # edge-tts is not licensed for a product we sell
        providers.append(EdgeProvider())
    providers.append(WindowsProvider())
    engine = TtsEngine(providers, settings.voice_cache_dir)
    return VoiceService(
        VoicePrefsStore(settings.voice_file), engine, system_player(), on_change=on_change
    )


def build_runtime(settings: Settings, *, dry_run: bool) -> Runtime:
    telemetry = Telemetry(None if dry_run else settings.telemetry_dir)
    bus = EventBus()
    watchdog: EdgeWatchdog | None = None
    stt: STTEngine | None = None
    room_store: RoomStore | None = None

    def browser_prefs_changed(state: BrowserState) -> None:
        service_ref[0].state.update(browser=state)

    prefs = BrowserPrefs(
        None if dry_run else settings.browser_file, on_change=browser_prefs_changed
    )

    def bookmarks_changed(items: list[Bookmark]) -> None:
        service_ref[0].state.update(bookmarks=items)

    bookmarks = BookmarkStore(
        None if dry_run else settings.bookmarks_file, on_change=bookmarks_changed
    )
    browser: Browser
    os_ctl: OSController
    screen: Screen
    if dry_run:
        fake_browser = PracticeBrowser()
        browser, os_ctl, screen = fake_browser, FakeOS(fake_browser), FakeScreen()
        router: TextLLM = DryRunRouter()
        vlm: VisionLLM = DryRunRouter()
        room_id = "dry-run"
    else:
        from executors.edge_cdp import EdgeCDP
        from executors.vision_grounding import MssScreen

        profile = settings.edge_profile_dir
        if (
            "edge_profile_dir" not in settings.model_fields_set
        ):  # ARMREST_EDGE_PROFILE_DIR always wins
            local = Path(os.environ.get("LOCALAPPDATA") or Path.home())
            profile = edge_profile_dir(profile, package_family_name(), local)
        watchdog = EdgeWatchdog(
            make_http_probe(settings.cdp_url),
            make_edge_launcher(settings.edge_path, profile, settings.cdp_port),
            telemetry=telemetry,
        )
        browser = EdgeCDP(settings.cdp_url, ensure_edge=watchdog.ensure_edge, prefs=prefs)
        os_ctl, screen = platform_os(), MssScreen(settings.hud_screen_index)
        router, vlm = build_llms(settings)
        stt = build_stt_engine(settings, telemetry)
        room_store = RoomStore(settings.room_file)
        room_id = room_store.load_or_create().room_id

    grounder = VisionGrounder(vlm, screen, telemetry)
    fullscreener = VideoFullscreener(browser, grounder, os_ctl, telemetry)
    deps = AgentDeps(router, browser, os_ctl, fullscreener, grounder, telemetry)
    deps.prefs = prefs
    deps.remote_input = settings.remote_input
    deps.bookmarks = bookmarks
    deps.memory = ConversationMemory(None if dry_run else settings.memory_file)
    deps.subtitles = SubtitleController(browser, grounder, os_ctl)
    deps.subtitle_lang = settings.subtitle_lang.strip().lower() or "en"
    # Spotify, VLC... (None: media keys only)
    deps.media_apps = FakeMediaApps() if dry_run else platform_media_apps()
    service_ref: list[CommandService] = []

    async def on_timer(info: TimerInfo) -> None:
        svc = service_ref[0]
        svc.progress(info.timer_id, "timer", "fired", info.label)
        action = {"pause": "panic", "sleep_display": "sleep_display"}.get(info.action)
        if action is not None:
            svc.submit(
                CommandRequest(
                    command_id=new_id(),
                    idempotency_key=f"timer-{info.timer_id}",
                    device_id=SLEEP_TIMER,
                    kind="button",
                    action=action,  # type: ignore[arg-type]
                )
            )

    def on_timers_changed() -> None:
        service_ref[0].state.update(timers=timers.list(), ringing=timers.ringing())

    timers = TimerService(on_timer, on_change=on_timers_changed)
    deps.timers = timers

    def on_voice_changed(voice: VoiceState) -> None:
        service_ref[0].state.update(voice=voice)

    if dry_run:  # no speakers: keep the saved choices and the settings flow, make no sound
        deps.voice = VoiceService(VoicePrefsStore(None), None, on_change=on_voice_changed)
    else:
        deps.voice = build_voice(settings, on_change=on_voice_changed)
    runner = AgentRunner(deps)
    service = CommandService(
        room_id=room_id,
        bus=bus,
        runner=runner,
        browser=browser,
        os_ctl=os_ctl,
        telemetry=telemetry,
        timers=timers,
        stt=stt,
        mode="lan" if dry_run else "cloud",
        remote_input=settings.remote_input,
        media_apps=deps.media_apps,
    )
    service_ref.append(service)
    if dry_run:
        service.roles.start_over()  # nothing saved, but the same rule: the first phone owns it
    else:
        service.roles = RoleStore(settings.room_file.parent / "roles.json")
        if room_store is not None and room_store.created:
            service.roles.start_over()  # nothing was paired to this room before
        service.use_shared_buttons(
            SharedButtonStore(settings.room_file.parent / "shared_buttons.json")
        )
        service.wifi_usage = WifiUsage(
            settings.room_file.parent / "usage.json",
            enabled=settings.share_usage,
            version=__version__,
        )
    deps.is_guest = service.is_guest
    deps.owner_name = lambda: service.roles.owner_name
    deps.reopen_tab = service.reopen_last_tab
    service.is_saved = bookmarks.has
    service.state.update(voice=deps.voice.state, browser=prefs.state, bookmarks=bookmarks.shown())
    return Runtime(service, telemetry, watchdog, room_id, room_store, bus, deps, stt)


def start_licensing(rt: Runtime, settings: Settings) -> asyncio.Task[None]:
    """Check the licence now and then; phones see trial days left, and commands stop at expiry."""
    manager = LicenceManager(
        channel(),
        is_packaged(),
        LicenceFile(settings.license_file),
        preview=is_preview(__version__),
    )
    key = settings.license_key.get_secret_value() if settings.license_key else None
    if key and not manager.uses_store:
        try:
            if manager.enter_key(key) is None:
                log.warning("ARMREST_LICENSE_KEY is not a valid %s licence key", APP_NAME)
        except OSError:  # it is read again at the next start
            log.warning("the licence key could not be saved", exc_info=True)
    rt.service.licence = manager
    service = rt.service

    def on_change(licence: Licence) -> None:
        log.info(
            "licence: %s (%s, %s days left)", licence.status, licence.source, licence.days_left
        )
        service.state.update(license=manager.state())

    return asyncio.create_task(manager.run(on_change), name="licensing")


async def amain(args: argparse.Namespace) -> None:
    init_dpi_awareness()
    settings = get_settings()
    logging.basicConfig(
        level=settings.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    if not args.dry_run:
        crash_reports.start(settings.crash_reports, settings.crash_dsn)
        datafiles.migrate(settings.room_file.parent)  # before anything reads the user's data
    rt = build_runtime(settings, dry_run=args.dry_run)
    if args.dry_run and rt.room_store is None:
        # --dry-run has no real identity, but pairing, LAN auth and the HUD QR all need one. Use a
        # throwaway store (or the file named by ARMREST_ROOM_FILE, so scripts can know the
        # secret) and a local room key, since there is no relay to hand one out.
        explicit = env_value("ROOM_FILE")
        path = (
            Path(explicit)
            if explicit
            else Path(tempfile.mkdtemp(prefix="cj-dryrun-")) / "room.json"
        )
        rt.room_store = RoomStore(path)
        rt.room_store.load_or_create()
        if rt.room_store.identity.room_key is None:
            rt.room_store.set_room_key(secrets.token_hex(32))
    if args.rotate_secret and rt.room_store is not None:
        rt.room_store.rotate_secret()
        log.warning("room secret rotated: previously printed or shown QR codes no longer pair")

    host = "127.0.0.1" if args.dry_run else settings.lan_host
    port = args.port or settings.lan_port
    if not args.port and not args.dry_run:
        port = lan_port.pick(host, port)
        lan_port.remember(port)
        if port != settings.lan_port:
            log.warning("port %d is taken; using %d", settings.lan_port, port)
            rt.health.notes.append(
                f"Another program uses port {settings.lan_port}, so phones on this Wi-Fi use "
                f"port {port} for now."
            )
    if not args.dry_run and settings_problems():
        names = ", ".join(settings_problems())
        rt.health.notes.append(
            f"config.env: {names} has a value that can't be used. Please fix it."
        )
    if rt.room_store is not None and rt.room_store.started_over:
        rt.health.notes.append("Your saved pairing couldn't be read. Pair your phones again.")
    lan_auth = LanAuth(rt.room_store, rt.pair_codes) if rt.room_store is not None else None
    stopping = asyncio.Event()  # Quit: phones' event streams end, so the server stops at once
    if lan_auth is not None:
        rt.service.on_revoke = lan_auth.revoke
        rt.service.on_access_lost = rt.pair_codes.rotate
        rt.service.revoked |= rt.room_store.identity.revoked - AT_THE_PC  # type: ignore[union-attr]
    app = create_app(
        rt.service,
        rt.telemetry,
        token_verifier=lan_auth.verify_token if lan_auth else None,
        pairing=lan_auth.pair if lan_auth else None,
        code_pairing=lan_auth.pair_with_code if lan_auth else None,
        allowed_origins=[
            qr_base_url(settings.pwa_base_url),
            f"http://localhost:{port}",
            f"http://127.0.0.1:{port}",
        ],
        static_dir=PWA_DIST,
        delete_cloud=(lambda: delete_cloud_data(rt)) if rt.room_store is not None else None,
        stopping=stopping,
    )
    server = make_server(app, host=host, port=port, settings=settings)

    def stop_server() -> None:
        stopping.set()
        server.should_exit = True  # serve() returns, and the finally below shuts down cleanly

    lifecycle.set_stopper(stop_server)
    await rt.service.start()
    background: list[asyncio.Task[None]] = []
    if not args.dry_run:
        background.append(start_licensing(rt, settings))
    if not args.dry_run:  # start/preload the local model now, not during your first command
        background.append(
            asyncio.create_task(prepare_brain(settings, rt.health), name="brain-warm-up")
        )
    sparkle_updates = sys.platform == "darwin" and getattr(sys, "frozen", False)
    if settings.update_check and shows_update_notice() and not args.dry_run and not sparkle_updates:
        service = rt.service

        def on_update(found: str | None) -> None:
            service.state.update(update_available=found)
            notify_update(rt, found)

        from update_check import run_update_check

        background.append(asyncio.create_task(run_update_check(on_update), name="update-check"))
    if rt.stt is not None:  # load the speech model now, not during your first voice command
        background.append(asyncio.create_task(warm_speech(rt.stt, rt.health), name="stt-warm-up"))
    else:
        rt.health.speech = "off"
    if args.hud and rt.room_store is not None:
        background.append(start_hud(rt, settings, host, port))
    if rt.watchdog is not None and not args.no_watchdog:
        background.append(asyncio.create_task(rt.watchdog.run(), name="edge-watchdog"))
    if rt.room_store is not None:
        # LAN only: the PC checks a friend's code itself (lan_auth), no relay to wait for
        rt.service.invite_code = lambda: rt.pair_codes.invite(need_relay=False)
    if rt.room_store is not None and rt.bus is not None and settings.relay_ws_url:
        service, room_store = rt.service, rt.room_store

        def on_cloud_status(status: str) -> None:
            if status != "up":
                room_store.ensure_local_key()
            service.state.update(mode="cloud" if status == "up" else "lan")

        cloud = CloudRelayClient(
            url=settings.relay_ws_url,
            store=rt.room_store,
            service=service,
            bus=rt.bus,
            telemetry=rt.telemetry,
            on_status=on_cloud_status,
            pair_codes=rt.pair_codes,
            wifi_usage=rt.service.wifi_usage,
        )
        rt.cloud = cloud
        # a friend's code goes through the relay, so it is offered only once the relay knows it
        rt.service.invite_code = lambda: rt.pair_codes.invite(need_relay=True)
        background.append(asyncio.create_task(cloud.run(), name="cloud-relay"))
    elif not args.dry_run:
        log.warning("ARMREST_RELAY_WS_URL is not set: running in LAN-only mode")
        rt.service.state.update(mode="lan")
        if rt.room_store is not None:
            rt.room_store.ensure_local_key()
    # after sleep timers are behind, and the old connection only looks alive: replace it at once
    background.append(asyncio.create_task(watch_for_wake(rt.woke), name="wake-watch"))
    if rt.room_store is not None and sys.stdout is not None and sys.stdout.isatty():
        # The URL embeds the room secret: show it on the console, never write it to log files.
        print(
            "Pair a phone:", rt.room_store.identity.pairing_url(qr_base_url(settings.pwa_base_url))
        )
    for task in background:
        task.add_done_callback(report_dead_task)
    log.info(
        "daemon up on http://%s:%d (room %s, dry_run=%s)", host, port, rt.room_id, args.dry_run
    )
    try:
        await server.serve()
    finally:
        await shutdown_runtime(rt, background)
        if not args.dry_run:
            lan_port.forget()
        log.info("daemon stopped (exit code %d)", lifecycle.exit_code())


def report_dead_task(task: asyncio.Task[None]) -> None:
    """A background job that ended by itself with an error: say so in the log (asyncio would only
    mention it when the task is thrown away, which for these is never)."""
    if not task.cancelled() and (exc := task.exception()) is not None:
        log.error("background task %r stopped", task.get_name(), exc_info=exc)


def make_server(app: object, *, host: str, port: int, settings: Settings) -> uvicorn.Server:
    config = uvicorn.Config(
        app,  # type: ignore[arg-type]
        host=host,
        port=port,
        log_level="warning",
        ws_max_size=64 * 1024,  # largest legitimate frame is a ~25 KB audio chunk
        ssl_certfile=str(settings.lan_tls_cert) if settings.lan_tls_enabled else None,
        ssl_keyfile=str(settings.lan_tls_key) if settings.lan_tls_enabled else None,
        timeout_graceful_shutdown=SHUTDOWN_GRACE_S,  # phones' event streams never end alone
    )
    return uvicorn.Server(config)


async def _bounded(name: str, step: Awaitable[object]) -> None:
    """One clean-up step on the way out: never longer than STEP_TIMEOUT_S, never raises."""
    try:
        await asyncio.wait_for(step, STEP_TIMEOUT_S)
    except TimeoutError:
        log.warning("shutdown: %s took over %.0fs; skipped", name, STEP_TIMEOUT_S)
    except Exception:  # noqa: BLE001 - one failing step must not stop the others
        log.warning("shutdown: %s failed", name, exc_info=True)


async def shutdown_runtime(rt: Runtime, background: list[asyncio.Task[None]]) -> None:
    """Stop everything the daemon started, in order, each step with a time limit."""
    for task in background:
        task.cancel()
    await _bounded("background tasks", asyncio.gather(*background, return_exceptions=True))
    if rt.deps is not None and rt.deps.voice is not None:
        await _bounded("voice", rt.deps.voice.aclose())
    await _bounded("commands", rt.service.stop())
    close = getattr(rt.deps.browser, "close", None) if rt.deps is not None else None
    if close is not None:  # ends Playwright's node.exe; the TV's Edge itself keeps running
        await _bounded("browser link", close())


async def delete_cloud_data(rt: Runtime) -> str | None:
    """The relay forgets this room and its phones; then this PC starts over with a new room.

    Nothing local changes unless the relay confirmed (else the old room would linger there).
    Returns None when done, or why it was not done.
    """
    assert rt.room_store is not None
    if rt.cloud is not None:
        if rt.cloud.status != "up":
            return "The cloud is not reachable right now. Try again when the PC is online."
        if not await rt.cloud.delete_room():
            return "The cloud did not confirm. Nothing was deleted; try again later."
    rt.room_store.start_over()
    rt.service.roles.start_over()  # a new room: the first phone to pair is its owner
    rt.service.roles.close()
    log.warning("cloud data deleted; restarting with a new room (phones must pair again)")
    # answer the request first, then restart with the new identity
    _restart_once_saved(rt.room_store, rt.service.roles)
    return None


def _restart_once_saved(store: RoomStore, roles: RoleStore) -> None:
    """Restart with the new room, but not while another program keeps it, or its empty list of
    owners, out of its file: the first phone to pair must be the owner."""

    def restart() -> None:
        if store.unsaved or not roles.written():
            _restart_once_saved(store, roles)
        else:
            lifecycle.request_exit(lifecycle.EXIT_RESTART)

    asyncio.get_running_loop().call_later(0.5, restart)


async def warm_speech(stt: STTEngine, health: Health) -> None:
    """Load the speech model now (not during the first voice command); the Status page shows it."""
    health.speech = "loading"
    if await stt.warm_up():  # never raises: a failed load is retried by the first command
        health.speech, health.speech_detail = "ready", "Ready."
    else:
        health.speech = "failed"
        health.speech_detail = "Voice commands can't load their speech model. Typing still works."


def start_control_center(
    rt: Runtime, settings: Settings, pairing_url: Callable[[], str | None]
) -> ControlCenter:
    """The PC window (Start menu, tray, second launch) and the welcome wizard on a fresh install."""
    from app_entry import app_log_dir
    from control.backend import RuntimeBackend
    from control.center import ControlCenter
    from control.ui_state import UiState

    store = rt.room_store
    assert store is not None
    backend = RuntimeBackend(
        settings=settings,
        service=rt.service,
        health=rt.health,
        probe_browser=make_http_probe(settings.cdp_url),
        ensure_browser=rt.watchdog.ensure_edge if rt.watchdog is not None else None,
        cloud=lambda: rt.cloud,  # created after the overlay
        pairing_url=pairing_url,
        delete_cloud=lambda: delete_cloud_data(rt),
        log_dir=app_log_dir(),
    )
    center = ControlCenter(backend, UiState(settings.room_file.parent / "ui.json"))
    rt.control = center
    rt.service.on_open_ui = center.open
    try:
        room_age = time.time() - settings.room_file.stat().st_ctime
    except OSError:
        room_age = 0.0
    # a moment after start: the overlay is up and the relay had a chance to list the phones
    asyncio.get_running_loop().call_later(3.0, center.welcome_if_needed, room_age)
    return center


def start_hud(rt: Runtime, settings: Settings, host: str, port: int) -> asyncio.Task[None]:
    """Create the TV overlay (needs a running QApplication) and the task that feeds it."""
    from hud.controller import HudController
    from hud.tray import QrTray
    from hud.tv_overlay import TvOverlay

    store = rt.room_store
    assert store is not None

    def cloud_url() -> str | None:
        return store.identity.pairing_url(qr_base_url(settings.pwa_base_url))

    def lan_url() -> str | None:
        ip = detect_lan_ip() if host in ("0.0.0.0", "") else host
        scheme = "https" if settings.lan_tls_enabled else "http"
        return store.identity.pairing_url(f"{scheme}://{ip}:{port}") if ip else None

    codes = rt.pair_codes

    def pair_code(transport: str) -> str | None:
        # through the cloud only once the relay confirmed it; on the LAN the PC checks it itself
        return codes.shown(need_relay=transport == "cloud")

    vm = HudViewModel(
        cloud_url=cloud_url,
        lan_url=lan_url,
        badge_hide_s=settings.hud_badge_hide_s,
        pair_code=pair_code,
    )
    overlay = TvOverlay(vm, settings.hud_screen_index)
    overlay.show()

    def toggle_qr() -> bool:
        shown = vm.toggle_qr()
        overlay.refresh()
        return shown

    async def reset_qr(keep: str | None = None, *, answering: bool = False) -> ActionResult:
        """New secret and pairing code: old QR codes and codes stop pairing, and the guests'
        phones are cut off (after friends leave). Owners' phones keep working. With ``keep``
        (the owner's phone asking), every other phone is cut off too. ``answering``: a command
        asked, and its result must reach the phone before the relay link is dropped."""
        store.rotate_secret()
        codes.rotate()
        if keep:
            rt.service.remove_other_phones(keep)
        else:
            rt.service.remove_guests()
        if rt.cloud is not None:  # the relay learns the new secret when the PC connects again
            if answering:
                rt.service.after_answer(rt.cloud.reconnect)
            else:
                await rt.cloud.reconnect()
        vm.show_qr()
        overlay.refresh()
        return ActionResult(True, "os")

    async def qr_action(action: str, device_id: str = "") -> ActionResult:
        if action == "hide":
            vm.hide_qr()
            overlay.refresh()
            return ActionResult(True, "os")
        if action == "reset":
            return await reset_qr(answering=True)
        if action == "clear" and device_id:
            return await reset_qr(keep=device_id, answering=True)
        toggle_qr()
        return ActionResult(True, "os")

    rt.service.on_qr_toggle = toggle_qr
    rt.service.state.update(agent=desktop_agent(tv_overlay=True))
    rt.service.on_activity = vm.touch

    def on_level(text: str) -> None:
        vm.level(text)
        overlay.refresh()

    rt.service.on_level = on_level
    if rt.deps is not None:
        rt.deps.qr_action = qr_action

        def show_qr() -> None:
            vm.show_qr()
            overlay.refresh()

        rt.deps.show_qr = show_qr
    center = start_control_center(rt, settings, vm.pairing_url)
    attach = getattr(center.backend, "attach_qr", None)
    if attach is not None:
        attach(toggle_qr, reset_qr)
    from macos import updates as mac_updates  # Sparkle; a no-op off a Mac and in a source copy

    sparkle = mac_updates.start()
    from control.qt_common import spawn

    tray = QrTray(
        toggle_qr,
        reset_qr,
        lambda: lifecycle.request_exit(lifecycle.EXIT_QUIT),
        open_app=center.open,
        check_updates=mac_updates.check_now if sparkle else None,
        media=lambda action: spawn(center.backend.press(action)),
    )
    rt.tray = tray  # keep the tray icon alive for the life of the app
    from PySide6.QtCore import QTimer

    def tray_status() -> None:
        tray.set_status(vm.status_line()[0])

    tray_timer = QTimer(overlay)  # lives and dies with the overlay
    tray_timer.setInterval(3000)
    tray_timer.timeout.connect(tray_status)
    tray_timer.start()
    tray_status()

    def new_phone(name: str, role: str) -> None:
        vm.new_phone(name)
        # Windows notifications are kept to the few things worth it: a phone that can now
        # control this PC is one (it may not be yours)
        detail = (
            " as a guest: playback, volume, tabs and voice. Make it an owner on the Phones page."
            if role == "guest"
            else "."
        )
        tray.notify(
            "New phone paired",
            f"{name} can now control this PC{detail}",
            lambda: center.open("Phones"),
        )

    rt.service.on_new_phone = new_phone

    def put_away() -> None:
        """Quit: the icon, the windows and the TV overlay go at once, before the clean-up."""
        tray.hide()
        center.close()
        overlay.hide()

    lifecycle.add_closer(put_away)
    controller = HudController(rt.service, vm, on_change=overlay.refresh)
    return asyncio.create_task(controller.run(), name="hud")


def notify_update(rt: Runtime, version: str | None) -> None:
    """One Windows notification per new version (ui.json remembers it), not one a day."""
    import update_check

    tray: Any = rt.tray  # hud.tray.QrTray and control.center.ControlCenter, made in start_hud
    center: Any = rt.control
    if not version or tray is None or center is None:
        return
    if center.ui_state.update_notified == version:
        return
    center.ui_state.mark_update_notified(version)
    tray.notify(
        f"{APP_NAME} {version} is out",
        "Click to download it. Your settings and phones stay as they are.",
        lambda: center.backend.open_url(update_check.RELEASES_PAGE),
    )


def run_with_qt(args: argparse.Namespace) -> None:
    """Run the daemon on a Qt-integrated event loop so the overlay and asyncio share a thread."""
    import qasync
    from PySide6.QtWidgets import QApplication

    app = QApplication.instance() or QApplication(sys.argv)
    loop = qasync.QEventLoop(app)
    asyncio.set_event_loop(loop)
    with loop:
        loop.run_until_complete(amain(args))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Armrest PC daemon")
    parser.add_argument(
        "--dry-run", action="store_true", help="use fakes instead of Edge/Windows/LLMs"
    )
    parser.add_argument("--no-watchdog", action="store_true", help="do not supervise Edge")
    parser.add_argument("--port", type=int, default=0, help="override the LAN/SSE port")
    parser.add_argument(
        "--hud", action="store_true", help="show the TV overlay (QR, toasts, timers)"
    )
    parser.add_argument(
        "--rotate-secret",
        action="store_true",
        help="issue a new QR secret (invalidates old QR codes; paired phones keep working)",
    )
    args = parser.parse_args(argv)
    with contextlib.suppress(KeyboardInterrupt):
        if args.hud:
            run_with_qt(args)
        else:
            asyncio.run(amain(args))
    return lifecycle.exit_code()  # EXIT_QUIT / EXIT_RESTART tell the supervisor what to do


if __name__ == "__main__":
    sys.exit(main())
