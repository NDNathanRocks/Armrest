"""LangGraph plan-act-verify state machine.

intent_router -> dom_executor -> (vision_fallback) -> post_action_verifier -> (recovery_node)

``max_attempts`` is the number of recovery rounds allowed after the first try.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, cast
from urllib.parse import urlsplit

from langgraph.graph import END, StateGraph
from pydantic import ValidationError

from agent.fastpath import (
    clock_text,
    how_long,
    minutes_until,
    normalize,
    only_says_when,
    plan_answer,
    plan_button,
    plan_moment,
    plan_text,
    plan_without_ai,
    respelled,
    rings_by_the_clock,
    timers_called,
    which_half,
)
from agent.memory import ConversationMemory
from agent.policy import (
    GUEST_REFUSAL,
    guest_refusal,
    key_allowed,
    normalize_keys,
    on_media_site,
    sanitize_untrusted,
    shared_url_allowed,
    url_allowed,
)
from agent.prompts import (
    CHOOSER_SYSTEM,
    ROUTER_SYSTEM,
    chooser_user_prompt,
    router_repair_prompt,
    router_user_prompt,
)
from agent.state import (
    ActionStep,
    AgentState,
    Intent,
    IntentPlan,
    StepOutcome,
    VerifyResult,
)
from bookmarks import BookmarkStore, CannotSave
from browser_prefs import BrowserPrefs
from command_queue import CommandRequest
from contracts import (
    AskPrompt,
    CmdResultPayload,
    FailReason,
    Suggestion,
    TimerInfo,
    fail_reason,
)
from executors.base import (
    SHUTDOWN_DELAY_S,
    ActionResult,
    Browser,
    MediaKey,
    OSController,
    PowerAction,
)
from executors.page_items import NO_SEARCH_BAR, NO_SUBTITLES
from executors.subtitles import SubtitleController, language_name
from executors.video_fullscreener import VideoFullscreener
from executors.vision_grounding import VisionGrounder
from llm.base import LLMError, TextLLM, brain_message
from media_sessions import AppCommand, MediaApps
from remote_input import key_combo_allowed
from telemetry import AttrValue, Span, Telemetry, new_trace_id
from timers import MAX_TIMER_MIN, MAX_TIMERS, SHUTDOWN_TIMER, TimerService, is_alarm
from voice import VoiceService, pref_message
from voice.replies import written_message

log = logging.getLogger(__name__)

ProgressFn = Callable[[str, str, str, str], None]  # command_id, node, status, detail

VISION_ELIGIBLE = {
    "click_text",
    "click_selector",
    "fullscreen",
    "close_ad",
    "vision_click",
    "subtitles",
}
# Ops only the user's own words (fastpath) may produce. The router prompt never offers them, but
# a web page that steers the model could still name them, so they are refused in code.
USER_ONLY_OPS = {"press_key", "qr_control", "bookmark", "browser_pref", "type", "power", "open_url"}
POWER_ACTIONS: frozenset[PowerAction] = frozenset({"lock", "sleep", "shutdown", "cancel_shutdown"})
BROWSER_MEDIA = {"play", "pause", "play_pause", "next", "prev"}
OS_FALLBACK_KEYS: dict[str, MediaKey] = {"play_pause": "play_pause", "next": "next", "prev": "prev"}
FAIL_MESSAGE = "Sorry, that did not work. Try again."
# Most time the brain may spend on one command, repair retry included: a slow CPU model behind a
# rate-limited cloud key must not leave the couch waiting for minutes.
ROUTER_BUDGET_S = 60.0
ROUTER_REPAIR_MIN_S = 10.0  # do not start the repair retry with less time than this left
NOT_ABLE = "I can't do that."
NO_SOUND = "This PC has no sound output right now."
CANNOT_OPEN = "I can't open that address."
ONLY_MEDIA_CLICKS = "I only click on video and music sites."
LEAVE_PAGE_MESSAGE = "I stayed on this page. Look on YouTube instead?"
OVER_THE_FILM = "The answer would cover what's playing. Search the web for it?"
# Failures that retrying cannot fix: end the command now with the step's own message, so write that
# message for the person on the sofa (recovery would press Escape and reload the page for nothing).
TERMINAL_REASONS = {
    "accessibility",
    "blocked",
    "no_media_app",
    "no_tab",
    "unsupported",
    "off_site",
    "item_not_found",
    "no_history",
    "no_search_bar",
    "nothing_to_cancel",
}
# Checks answered by Windows, not by the page: a retry must leave the page alone.
OS_PREDICATES = frozenset({"volume_set", "muted", "unmuted"})
BROWSER_NAV_ACTIONS = frozenset(
    {
        "back",
        "forward",
        "reload",
        "new_tab",
        "next_tab",
        "prev_tab",
        "scroll_up",
        "scroll_down",
        "duplicate_tab",
        "exit_fullscreen",
    }
)
_ASKED_TO_SEARCH = re.compile(r"\b(?:you ?tube|music|search|look up)\b", re.I)
_ASKED_FOR_NEW_TAB = re.compile(r"\bnew (?:tab|window)\b", re.I)
_OPENS_PAGES = frozenset({"navigate", "page_search"})
_PICKED = re.compile(
    r"\b(?:play|open|click|select|choose|pick|watch|put on|first|second|third|top|best|"
    r"number|result|link|go to)\b",
    re.I,
)
_SEARCHING = re.compile(r"^(?:search|look up|find|google)\b", re.I)


def without_unrequested_clicks(plan: IntentPlan, utterance: str) -> IntentPlan:
    """ "Search for X" types it in, presses Enter and waits: the user picks the result.

    The router sometimes tacks on a click on the first result or sets play=true; drop that
    unless the user actually asked to open or play something."""
    if not _SEARCHING.match(utterance.strip()) or _PICKED.search(utterance):
        return plan
    steps: list[ActionStep] = []
    for step in plan.steps:
        if step.op == "click_item":
            continue
        if step.op == "navigate" and step.args.get("play"):
            step = step.model_copy(update={"args": {**step.args, "play": False}, "expect": None})
        steps.append(step)
    return plan.model_copy(update={"steps": steps}) if steps != plan.steps else plan


# A jump this long is held against what is left: a film's very end would start the next one.
FAR_S = 60
_NEVER_MIND = re.compile(r"^(?:never ?mind|forget it|cancel(?: that)?|no thanks?|nothing)$", re.I)
_FORGET = re.compile(r"^(?:forget (?:that|everything|all of that)|clear (?:your )?memory)$", re.I)


def _words(text: str) -> list[str]:
    """In any script, without the little words: "skip the intro" names "Skip Intro"."""
    return [w for w in re.findall(r"\w+", text.lower()) if w not in ("the", "this", "a", "an")]


def may_click(step: ActionStep, plan: IntentPlan | None, utterance: str) -> bool:
    """The fast path's labels are the user's own words, or ours for what they asked ("next
    episode"); only a model's have to be held against what was said."""
    if plan is not None and plan.source == "fastpath":
        return True
    return user_said(str(step.args.get("text", "")), utterance)


def user_said(text: str, utterance: str) -> bool:
    """A click by words is only trusted when the user actually said those words, so a page (or a
    confused model) can never make us click something the user did not name."""
    words = _words(text)
    spoken = f" {' '.join(_words(utterance))} "
    return bool(words) and f" {' '.join(words)} " in spoken  # whole words, not "play" in "display"


def split_reply(plan: IntentPlan) -> tuple[IntentPlan, str | None, dict[str, Any] | None]:
    """Take the assistant's own words out of a plan: (actions only, what to say, question)."""
    say = [str(s.args.get("text", "")).strip() for s in plan.steps if s.op == "say"]
    asks = [s for s in plan.steps if s.op == "ask"]
    if not say and not asks:
        return plan, None, None
    actions = [s for s in plan.steps if s.op not in ("say", "ask")]
    ask: dict[str, Any] | None = None
    if asks:
        a = asks[0].args
        raw = str(a.get("choices", ""))
        choices = [c.strip() for c in raw.split("|") if c.strip()][:6] if raw else []
        ask = {"question": str(a.get("question", "")).strip()[:300], "choices": choices}
    return (
        plan.model_copy(update={"steps": actions}),
        " ".join(t for t in say if t)[:400] or None,
        ask,
    )


def with_requested_new_tab(plan: IntentPlan, utterance: str) -> IntentPlan:
    """ "Open a new tab and play X": a model that forgets the tab step would replace the page the
    TV is showing, so the request itself decides, not the model."""
    if (
        not _ASKED_FOR_NEW_TAB.search(utterance)
        or re.search(r"\bclose\b", utterance, re.I)
        or len(plan.steps) >= 8
        or not any(s.op in _OPENS_PAGES for s in plan.steps)
        or any(s.op == "browser_nav" and s.args.get("action") == "new_tab" for s in plan.steps)
    ):
        return plan
    first = next(i for i, s in enumerate(plan.steps) if s.op in _OPENS_PAGES)
    tab = ActionStep(op="browser_nav", args={"action": "new_tab"})
    return plan.model_copy(update={"steps": [*plan.steps[:first], tab, *plan.steps[first:]]})


def _is_web_page(url: str) -> bool:
    return url.startswith(("http://", "https://"))


@dataclass
class AgentDeps:
    router: TextLLM
    browser: Browser
    os_ctl: OSController
    fullscreener: VideoFullscreener
    grounder: VisionGrounder
    telemetry: Telemetry
    timers: TimerService | None = None
    subtitles: SubtitleController | None = None
    subtitle_lang: str = "en"  # default language for "turn on subtitles"
    voice: VoiceService | None = None  # spoken replies; None = silent (tests, no speakers)
    bookmarks: BookmarkStore | None = None  # saved pages
    remote_input: bool = (
        True  # spoken key presses follow ARMREST_REMOTE_INPUT like the phone keyboard
    )
    prefs: BrowserPrefs | None = None  # ad blocking etc.
    memory: ConversationMemory | None = None  # last few turns + a question awaiting an answer
    show_qr: Callable[[], None] = lambda: None  # set by main when a HUD exists
    # ("hide" | "toggle" | "reset" | "clear", asking phone) -> what happened; set by main (None =
    # no TV overlay here). "reset" also cuts off guest phones, "clear" every phone but the asker.
    qr_action: Callable[[str, str], Awaitable[ActionResult]] | None = None
    progress: ProgressFn = lambda *_: None
    verify_delays_s: tuple[float, ...] = (0.0, 0.4, 0.8)
    is_guest: Callable[[str], bool] = lambda _device_id: False  # set by main (roles.py)
    owner_name: Callable[[], str] = lambda: ""  # whom a guest can ask, when they gave a name
    # the last tab that was closed, back on screen; set by the service, which kept its address
    reopen_tab: Callable[[], Awaitable[ActionResult]] | None = None
    media_apps: MediaApps | None = None  # Spotify, VLC...: Windows media sessions (None = keys)


def extract_json(text: str) -> str:
    fenced = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    start, end = fenced.find("{"), fenced.rfind("}")
    if start == -1 or end < start:
        raise ValueError("no JSON object in reply")
    return fenced[start : end + 1]


VOLUME_LOOK_S = 0.04
NOT_CAUGHT = "Sorry, I did not catch that. Try “pause”, “play lofi” or “what can you do?”."
TOO_LONG = "Timers can run for up to 24 hours"
TOO_MANY = f"{MAX_TIMERS} timers are running. Cancel one first."
ONE_STEP_WORDS = {
    "timer_cancel": "Timer cancelled",
    "close_ad": "Skipped the ad",
    "sleep_display": "Screen off",
    "wake_display": "Screen on",
    "show_qr": "QR code on the TV",
}
MEDIA_WORDS = {
    "play": "Playing",
    "pause": "Paused",
    "play_pause": "Play / pause",
    "next": "Next",
    "prev": "Previous",
    "vol_up": "Louder",
    "vol_down": "Quieter",
}


def key_message(args: dict[str, str | int | float | bool]) -> str:
    """What a media key did, in a word."""
    key = str(args.get("key", ""))
    if key == "mute":
        return {"on": "Muted", "off": "Sound on"}.get(str(args.get("state")), "Mute switched")
    return MEDIA_WORDS.get(key, "Done")


SITE_NAMES = {  # as the services write themselves
    "netflix": "Netflix",
    "youtube": "YouTube",
    "disney": "Disney+",
    "prime": "Prime Video",
    "amazon prime": "Prime Video",
    "apple tv": "Apple TV",
    "youtube music": "YouTube Music",
    "prime video": "Prime Video",
    "disney plus": "Disney+",
    "disney+": "Disney+",
    "hulu": "Hulu",
    "twitch": "Twitch",
    "spotify": "Spotify",
}


def _understood(plan: IntentPlan | None) -> bool:
    return (
        plan is not None
        and plan.intent is not Intent.UNKNOWN
        and bool(plan.steps)
        and plan.confidence >= 0.35
    )


WHICH_ALARM = "There are several. Say which one, like “change the 7 am alarm to"


def timer_message(args: dict[str, str | int | float | bool]) -> str:
    """What was set, so a misheard number is noticed now and not when it goes off."""
    clock, label = str(args.get("at", "")), str(args.get("label", ""))
    noun = "Alarm" if clock else "Timer"
    span = clock or how_long(float(args["minutes"]))
    if args.get("back"):  # an undo: "for 4 minutes 59 seconds" is not what anyone set
        kind = {"pause": "sleep", "sleep_display": "screen"}.get(str(args.get("action")), "")
        named = "" if label[:1].isdigit() or len(label.split()) > 2 else label.lower()
        by_clock = rings_by_the_clock(label)
        what = "alarm" if not kind and (args.get("alarm") or by_clock) else "timer"
        named = label.lower() if by_clock else named
        return f"The {kind or named} {what} is back".replace("  ", " ")
    if args.get("action") == "pause":
        return f"Pausing {'at' if clock else 'in'} {span}"
    if args.get("alarm") and not clock:  # "set an alarm for 20 minutes", "wake me in an hour"
        return f"Alarm in {span}" + ("" if label[:1].isdigit() else f": {label}")
    if args.get("action") == "sleep_display":
        return f"Screen off {'at' if clock else 'in'} {span}"
    if not label or label in ("timer", clock) or label[0].isdigit():
        return f"{noun} set for {span}"
    if clock or len(label.split()) > 2:  # "turn off the oven" is no name for a timer
        return f"{noun} set for {span}: {label}"
    return f"{label} timer set for {span}"


def more_message(args: dict[str, str | int | float | bool], name: str) -> str:
    """More time, or another length, and for which timer: "pasta timer"."""
    span = how_long(float(args["minutes"]))
    return (
        f"{name[0].upper()}{name[1:]} changed to {span}"
        if args.get("total")
        else f"Added {span} to the {name}"
    )


def bell_message(timer: TimerInfo) -> str:
    """What stopped ringing."""
    label = timer.label
    if is_alarm(timer):
        return "Alarm stopped"
    plain = label[:1].isdigit() or " " in label
    return "Timer stopped" if plain else f"{label} timer stopped"


def click_message(text: str) -> str:
    """What was pressed: never a bare "Done"."""
    if text == "Next Episode":
        return "Next episode"
    if text.startswith("Skip "):
        return f"Skipped the {text.removeprefix('Skip ').lower()}"
    return f"Pressed “{text[:60]}”"


def leave_offer(query: str, play: bool) -> dict[str, str]:
    """The TV stayed on its page: one tap says that YouTube was meant."""
    short = query if len(query) <= 30 else f"{query[:29].rstrip()}…"
    if play:
        return {"label": f"Play “{short}” on YouTube", "text": f"play {query[:400]} on youtube"}
    return {"label": f"Search YouTube for “{short}”", "text": f"search youtube for {query[:400]}"}


def _names_a_title(utterance: str) -> bool:
    """ "Play dune", and not "play episode 5", which is something on the page."""
    plan = plan_without_ai(utterance)
    return plan is not None and "query" in plan.steps[0].args


_TYPING = re.compile(r"(?:type|write) \S.*", re.IGNORECASE)
HOW_TO_TYPE = "To type on the TV, open Keys on your phone and tap “Tap here to type on the TV”."


def not_understood(utterance: str, why: str, refusal: str) -> dict[str, Any]:
    """The end of a command nobody could make sense of, with what may help. ``refusal``: what a
    guest is told who may not do something ("" for an owner)."""
    words = normalize(utterance)
    if _TYPING.fullmatch(words):  # no words for YouTube, and not for guests
        why, offer = refusal or HOW_TO_TYPE, None
    elif re.search(r"\b(?:timers?|alarms?|remind)\b", words):  # nor are these
        offer = None
    else:
        offer = search_offer(utterance)
    return {"status": "failed", "final_message": why, "suggest": offer}


def search_offer(utterance: str) -> dict[str, str] | None:
    """What was said may be the name of something: one tap looks for it on YouTube."""
    words = normalize(utterance)
    words = re.sub(r"^(?:play|watch|put on|listen to|search(?: for)?|find|open) ", "", words)
    if not 2 <= len(words) <= 80:
        return None
    short = words if len(words) <= 30 else f"{words[:29].rstrip()}…"
    return {"label": f"Search YouTube for “{short}”", "text": f"search youtube for {words}"}


def _named_timers(
    timers: TimerService, args: dict[str, str | int | float | bool]
) -> list[TimerInfo]:
    """The timers those words mean: "the pasta timer", "the sleep timer", or any."""
    label = str(args.get("label", ""))
    every = [t for t in timers.list() if t.timer_id != SHUTDOWN_TIMER]
    some = [t for t in every if args.get("kind") != "sleep" or t.action != "notify"]
    if args.get("kind") == "sleep":  # "Go to sleep" is a reminder's name, not a kind of timer
        name = str(args.get("named") or f"{label} sleep".strip())
        notes = [t for t in every if t.action == "notify"]
        own = [notes[i] for i in timers_called([t.label for t in notes], name)]
        if own and (not some or name != "sleep"):
            return own
    if args.get("kind") == "alarm":  # (the pasta timer is none)
        some = [t for t in some if is_alarm(t)]
    if not label:
        return some
    called = [some[i] for i in timers_called([t.label for t in some], label)]
    # "the 20 minute alarm" and "the 20 minute timer", when there are both
    return [t for t in called if is_alarm(t) == bool(args.get("alarm"))] or called


def _time_to_go(seconds: float) -> str:
    """ "4:59", and from an hour on without the seconds: "1 hour 28 minutes"."""
    return clock_text(seconds) if seconds < 3600 else how_long(round(seconds / 60))


def which_timer(plan: IntentPlan, timers: TimerService | None) -> IntentPlan:
    """ "Cancel the timer" while several run: ask, instead of stopping someone's sleep timer.
    Asked before anything else of the same sentence is done."""
    vague = [
        s
        for s in plan.steps
        if s.op in ("timer_cancel", "timer_add") and not {*s.args} - {"kind", "minutes"}
    ]
    if not vague or timers is None:
        return plan
    meant = _named_timers(timers, vague[0].args)
    rings = vague[0].args.get("kind") == "alarm" and any(map(is_alarm, timers.ringing()))
    if len(meant) < 2 or rings:  # "stop the alarm": the one that rings
        return plan
    asleep = [t for t in meant if t.action != "notify"]

    def name(t: TimerInfo) -> str:
        if t.action == "notify":
            return t.label
        return "sleep" if len(asleep) == 1 else f"{t.label} sleep"

    def called(t: TimerInfo) -> str:
        return f"{name(t)} {'alarm' if is_alarm(t) else 'timer'}"

    if vague[0].op == "timer_add":
        more = how_long(float(vague[0].args["minutes"]))
        choices = [*dict.fromkeys(f"Add {more} to the {called(t)}" for t in meant[:6])]
    else:
        choices = [*dict.fromkeys(f"Cancel the {called(t)}" for t in meant[:5])]
        choices.append("Cancel everything" if any(map(is_alarm, meant)) else "Cancel all timers")
    which = "Which one?" if any(map(is_alarm, meant)) else "Which timer?"
    ask = {"question": which, "choices": "|".join(choices)}
    return plan.model_copy(update={"steps": [ActionStep(op="ask", args={**ask})]})


def _only_the_tv_knows(plan: IntentPlan | None) -> bool:
    """A question about what plays, or a key that does one of two things: the plan does not say
    which, so the answer is spoken as it was found."""
    step = plan.steps[0] if plan is not None and len(plan.steps) == 1 else None
    if step is None:
        return False
    key = step.args.get("key") if step.op == "media_key" else None
    return (
        step.op in ("whats_playing", "time_left", "timer_seen", "timer_add")
        # which alarm stays, and at what time one rings
        or (step.op == "timer_cancel" and bool({"every", "kind"} & {*step.args}))
        or (step.op == "timer_start" and bool({"at", "alarm", "instead"} & {*step.args}))
        or key == "play_pause"
        or (key == "mute" and step.args.get("state") == "toggle")
    )


def success_message(plan: IntentPlan) -> str:
    if len(plan.steps) > 1 and all(s.args.get("back") for s in plan.steps):
        return "The timers are back"
    for step in plan.steps:
        if step.op == "voice_pref":
            return pref_message(step.args)
        if step.op == "press_key":
            mods = str(step.args.get("mods", "")).replace("+", " ")
            return f"Pressed {(mods + ' ' + str(step.args.get('key', ''))).strip().upper()}"
        if step.op == "choose":
            return f"Playing {plan.slots.get('query', 'your pick')}"
        if step.op == "speed" and "rate" in step.args:
            return f"Speed {float(step.args['rate']):g}x"
        if step.op == "speed":
            return "Faster" if float(step.args.get("delta", 0)) > 0 else "Slower"
        if step.op == "bookmark":
            return {
                "add": "Saved this page",
                "remove": "Removed the saved page",
                "open": "Opened your saved page",
            }.get(str(step.args.get("action")), "Done")
        if step.op == "qr_control":
            return {
                "hide": "QR code hidden",
                "reset": "New QR code ready. Guest phones removed",
                "clear": "New QR code ready. Every other phone removed",
                "toggle": "QR code toggled",
            }.get(str(step.args.get("action")), "Done")
        if step.op == "browser_pref":
            return "Pop-up protection on" if step.args.get("adblock") else "Pop-up protection off"
        if step.op == "power":
            return {
                "lock": "PC locked",
                "sleep": "The PC is going to sleep",
                "shutdown": f"Shutting down in {SHUTDOWN_DELAY_S} seconds. Say “cancel” to stop it",
                "cancel_shutdown": "Shutdown cancelled",
            }.get(str(step.args.get("action")), "Done")
        if step.op == "timer_cancel" and step.args.get("timer_id") == SHUTDOWN_TIMER:
            return "Shutdown cancelled"
        if step.op == "timer_cancel" and step.args.get("every"):
            return {"alarm": "Alarms cancelled", "any": "Timers and alarms cancelled"}.get(
                str(step.args.get("kind")), "Timers cancelled"
            )
        if step.op == "timer_start" and len(plan.steps) == 1:
            return timer_message(step.args)
        if step.op == "timer_add" and len(plan.steps) == 1:
            name = str(step.args.get("label") or step.args.get("kind") or "")
            return more_message(step.args, "alarm" if name == "alarm" else f"{name} timer".strip())
        if step.op == "open_url":
            address = plan.slots.get("address")
            return f"Opened {address}" if address else "Opened your link on the TV"
        if step.op == "click_text" and len(plan.steps) == 1:
            return click_message(str(step.args.get("text", "")))
    several = written_message(plan)
    if several is not None:
        return several
    for step in plan.steps:
        if step.op == "subtitles":
            if step.args.get("state") == "off":
                return "Subtitles off"
            lang = str(step.args.get("lang") or "")
            return f"Subtitles on ({language_name(lang).capitalize()})" if lang else "Subtitles on"
        if step.op == "web_search":
            return f"Searching the web for {step.args.get('query', 'that')}"
        if step.op == "page_search":
            site = str(plan.slots.get("site") or "")
            where = f"{SITE_NAMES.get(site) or site.title()} " if site else ""
            return f"Searched {where}for {step.args.get('query', 'that')}"
    if plan.intent is Intent.MEDIA_PLAY:
        pick = next((s.args for s in plan.steps if s.op == "click_item"), None)
        if pick is not None:
            number = pick.get("result")
            return f"Opened number {number}" if number not in (None, 1, -1) else "Opened it"
        if any(s.op == "navigate" and s.args.get("play") is False for s in plan.steps):
            return f"Showing results for {plan.slots.get('query', 'your search')}"
        return f"Playing {plan.slots.get('query', 'your request')}"
    if plan.intent is Intent.TAB:
        nav = next((s.args.get("action") for s in plan.steps if s.op == "browser_nav"), None)
        return {
            "new_tab": "New tab",
            "back": "Went back",
            "forward": "Went forward",
            "reload": "Reloaded",
            "next_tab": "Next tab",
            "prev_tab": "Previous tab",
            "duplicate_tab": "Tab duplicated",
            "reopen_tab": "The tab is back",
            "exit_fullscreen": "Left fullscreen",
            "scroll_up": "Scrolled up",
            "scroll_down": "Scrolled down",
        }.get(str(nav), "Tab closed" if nav is None else "Done")
    last = plan.steps[-1] if plan.steps else None
    if last is not None and last.op == "navigate" and last.args.get("url"):
        site = str(plan.slots.get("site") or "")
        host = (urlsplit(str(last.args["url"])).hostname or "").removeprefix("www.")
        return f"Opened {SITE_NAMES.get(site) or site.title() or host}" if site or host else "Done"
    if last is not None and last.op in ONE_STEP_WORDS:
        return ONE_STEP_WORDS[last.op]
    if last is not None and last.op == "media_key":
        return key_message(last.args)
    if last is not None and last.op == "volume_set":
        return f"Volume {int(last.args.get('level', 0))}%"
    if last is not None and last.op == "seek" and "to_s" in last.args:
        return f"At {clock_text(float(last.args['to_s']))}"
    if last is not None and last.op == "seek":
        by = int(last.args.get("delta_s", 0))
        if by <= -100_000:
            return "From the start"
        span = f"{abs(by)} seconds" if abs(by) < 60 else how_long(abs(by) / 60)
        return f"{'Forward' if by > 0 else 'Back'} {span}"
    return "Fullscreen" if plan.intent is Intent.FULLSCREEN else "Done"


def _only_told(state: AgentState) -> bool:
    """An answer, and nothing done: the phone puts no tick beside it."""
    steps = state.plan.steps if state.plan is not None else []
    told = all(s.op in ("say", "time_left", "whats_playing") for s in steps)
    return told and (bool(steps) or bool(state.reply))


def failure_detail(state: AgentState) -> str:
    """One short line for the phone's log: what we understood and which step failed why."""
    parts: list[str] = []
    if state.plan is not None:
        steps = ",".join(s.op for s in state.plan.steps) or "none"
        parts.append(f"{state.plan.intent.value} via {state.plan.source} [{steps}]")
    else:
        parts.append("no plan")
    for o in state.outcomes:
        if not o.ok:
            parts.append(f"step{o.step_index}/{o.tier}: {o.error or 'failed'}")
    if state.verify is not None and not state.verify.passed:
        parts.append(f"verify {state.verify.predicate} failed")
    return "; ".join(parts)[:400]


def failure_reason(state: AgentState) -> FailReason:
    """Why the command failed, as a fixed code for the anonymous stats (never free text)."""
    if state.plan is None:
        return "not_understood"
    for o in state.outcomes:
        if not o.ok:
            return fail_reason(o.reason)
    if state.verify is not None and not state.verify.passed:
        return "verify_failed"
    return "other"


def _overall_tier(outcomes: list[StepOutcome]) -> str:
    tiers = {o.tier for o in outcomes if o.ok}
    for tier in ("vision", "js", "dom", "os"):
        if tier in tiers:
            return tier
    return "none"


def build_graph(deps: AgentDeps) -> Any:
    tele = deps.telemetry

    # ------------------------------------------------------------------ helpers

    def node(
        name: str,
    ) -> Callable[
        [Callable[[AgentState, Span], Awaitable[dict[str, Any]]]],
        Callable[[AgentState], Awaitable[dict[str, Any]]],
    ]:
        def deco(
            fn: Callable[[AgentState, Span], Awaitable[dict[str, Any]]],
        ) -> Callable[[AgentState], Awaitable[dict[str, Any]]]:
            async def wrapped(state: AgentState) -> dict[str, Any]:
                deps.progress(state.command_id, name, "start", "")
                attrs: dict[str, AttrValue] = {
                    "cj.command_id": state.command_id,
                    "cj.attempt": state.attempts,
                }
                with tele.span(f"agent.node.{name}", attributes=attrs) as span:
                    update = await fn(state, span)
                deps.progress(state.command_id, name, "done", str(update.get("status", "")))
                return update

            return wrapped

        return deco

    async def route_with_llm(state: AgentState, span: Span) -> IntentPlan | None:
        snap = await deps.browser.snapshot()
        # The tab title is page-controlled text: quote it as bounded, markup-free untrusted data
        # and never include the URL.
        title = sanitize_untrusted(snap.title)
        try:
            items = await deps.browser.list_items(30)
        except Exception:  # the page is a convenience for routing, never a reason to fail
            items = []
        listing = " | ".join(f"{c.index}: {sanitize_untrusted(c.text, 50)}" for c in items)
        context = (
            f"site={'media' if on_media_site(snap.url) else 'other'} "  # never the hostname
            f"<untrusted_page_title>{title}</untrusted_page_title> "
            f"<untrusted_page_items>{listing}</untrusted_page_items> "
            f"playing={snap.is_playing} fullscreen={snap.is_fullscreen}"
        )
        if deps.memory is not None:
            recent = deps.memory.render()
            pending = deps.memory.pending(state.issued_by)
            if recent:
                context += "\n" + recent
            if pending is not None:
                context += (
                    f"\n<pending_question>{sanitize_untrusted(pending.question, 200)}"
                    f"</pending_question>"
                )
        user = router_user_prompt(state.utterance, context)
        bad_reply, error = "", ""
        deadline = time.monotonic() + ROUTER_BUDGET_S
        for attempt in range(2):  # one repair retry
            left = deadline - time.monotonic()
            if attempt > 0 and left < ROUTER_REPAIR_MIN_S:
                break
            prompt = (
                user if attempt == 0 else router_repair_prompt(state.utterance, bad_reply, error)
            )
            with tele.span("llm.call", attributes={"cj.purpose": "router"}) as llm_span:
                try:
                    reply = await asyncio.wait_for(
                        deps.router.complete(ROUTER_SYSTEM, prompt), left
                    )
                except TimeoutError as exc:
                    raise LLMError("the brain took too long to answer", "timeout") from exc
                llm_span.set_attribute("gen_ai.system", reply.system)
                llm_span.set_attribute("gen_ai.request.model", reply.model)
                llm_span.set_attribute("gen_ai.usage.input_tokens", reply.input_tokens)
                llm_span.set_attribute("gen_ai.usage.output_tokens", reply.output_tokens)
            try:
                plan = IntentPlan.model_validate(json.loads(extract_json(reply.text)))
                plan = plan.model_copy(update={"source": "llm"})
                if any(step.op in USER_ONLY_OPS for step in plan.steps):
                    raise ValueError("that op is only for the user's own commands")
                return without_unrequested_clicks(
                    with_requested_new_tab(plan, state.utterance), state.utterance
                )
            except (ValueError, ValidationError) as exc:
                bad_reply, error = reply.text, str(exc)
                span.set_attribute("cj.router_repairs", attempt + 1)
        return None

    # ------------------------------------------------------------------ nodes

    def guest_words() -> str:
        owner = deps.owner_name()
        return f"Guests can't do that. Ask {owner}." if owner else GUEST_REFUSAL

    def plan_now(utterance: str, may_call_off: bool = True) -> IntentPlan | None:
        """A bell, or a countdown to the PC's shutdown, is what a bare "stop" is about.
        ``may_call_off``: a guest's is about the film, as the shutdown is not theirs."""
        if deps.timers is None:
            return None
        ringing = [(t.timer_id, t.label) for t in deps.timers.ringing()]
        others = [t.action for t in deps.timers.list()]
        shutting_down = "shutdown" in others
        running = len(others) > shutting_down
        return plan_moment(
            utterance, ringing, deps.timers.rang_ago(), running, shutting_down and may_call_off
        )

    @node("intent_router")
    async def intent_router(state: AgentState, span: Span) -> dict[str, Any]:
        plan = state.plan
        said = state.utterance.strip().strip(" .!?").lower()
        if deps.memory is not None and plan is None:
            if _FORGET.match(said):
                deps.memory.clear()
                return {"status": "done", "final_message": "Okay, forgotten."}
            if _NEVER_MIND.match(said) and deps.memory.pending(state.issued_by) is not None:
                deps.memory.clear_pending(state.issued_by)
                return {"status": "done", "final_message": "Okay, never mind."}
        if plan is None:
            waiting = deps.memory.pending(state.issued_by) if deps.memory is not None else None
            if waiting is not None:
                plan = plan_answer(waiting.question, waiting.choices, state.utterance)
            plan = (
                plan_now(state.utterance, may_call_off=not deps.is_guest(state.issued_by))
                or plan
                or plan_text(state.utterance)
                or plan_now(state.utterance)
            )
            if (
                plan is not None
                and waiting is not None
                and any(s.op == "click_item" for s in plan.steps)
            ):
                plan = None  # "the second one" answers my question, it is not a click on the page
        if plan is None:
            try:
                plan = await route_with_llm(state, span)
            except LLMError as exc:
                span.set_error(exc)
                plan = plan_without_ai(state.utterance)
                if plan is None:
                    refusal = guest_words() if deps.is_guest(state.issued_by) else ""
                    return not_understood(state.utterance, brain_message(exc), refusal)
            talking = plan is not None and any(s.op in ("say", "ask") for s in plan.steps)
            if not talking and not _understood(plan):  # perhaps only a slip of the thumb
                plan = respelled(state.utterance) or plan
        span.set_attribute("cj.intent", plan.intent.value if plan else "unknown")
        span.set_attribute("cj.intent_source", plan.source if plan else "llm")
        if deps.memory is not None:
            deps.memory.clear_pending(state.issued_by)  # the answer is being handled right now
        reply: str | None = None
        ask: dict[str, Any] | None = None
        if plan is not None:
            plan, reply, ask = split_reply(which_timer(plan, deps.timers))
        if plan is not None and (reply or ask):  # the assistant is talking: no confidence gate
            words = reply or (ask or {}).get("question") or ""
            update: dict[str, Any] = {"plan": plan, "reply": reply, "ask": ask}
            if not plan.steps:
                return {**update, "status": "done", "final_message": str(words)}
            return {**update, "status": "executing"}
        if not _understood(plan):
            refusal = guest_words() if deps.is_guest(state.issued_by) else ""
            return {"plan": plan, **not_understood(state.utterance, NOT_CAUGHT, refusal)}
        return {"plan": plan, "status": "executing"}

    async def time_left(a: dict[str, str | int | float | bool]) -> ActionResult:
        """ "How long is left on the rice timer?": said right away, with the film going on."""
        if a.get("of") == "clock":
            now = datetime.now()
            said = f"It's {now.hour % 12 or 12}:{now:%M} {'pm' if now.hour >= 12 else 'am'}"
            return ActionResult(True, "os", observed={"say": said})
        some = _named_timers(deps.timers, a) if deps.timers is not None and "of" not in a else []
        if some:
            some.sort(key=lambda t: t.ends_at)
            each: list[str] = []
            alarms: list[str] = []
            for t in some[:3]:
                to_go = t.ends_at - time.time()
                if is_alarm(t):
                    timed = t.label[:1].isdigit() and not rings_by_the_clock(t.label)
                    which = "alarm" if timed else f"{t.label} alarm"
                    alarms.append(f"{which} in {how_long(max(1, round(to_go / 60)))}")
                    continue
                plain = "" if len(some) == 1 and t.label[:1].isdigit() else t.label
                name = {"pause": "Sleep", "sleep_display": "Screen off"}.get(t.action, plain)
                each.append(f"{name}: {_time_to_go(to_go)}" if name else _time_to_go(to_go))
            said = ", ".join([f"{', '.join(each)} left"] * bool(each) + alarms)
            return ActionResult(True, "os", observed={"say": said[:1].upper() + said[1:]})
        if "label" in a or "kind" in a:
            return no_timer(a)
        snap = await deps.browser.snapshot()
        if snap.duration_s and snap.position_s is not None:
            left = clock_text(snap.duration_s - snap.position_s)
            return ActionResult(True, "dom", observed={"say": f"{left} left of what's playing"})
        gone = "I can't tell how long is left." if "of" in a else "There is no timer running."
        return ActionResult(False, "os", gone, "unsupported")

    def stop_bell(timer_id: str, minutes: float) -> ActionResult:
        """Answered on one phone, a timer stops ringing on all; ``minutes``: and rings again."""
        ringing = deps.timers.ringing() if deps.timers is not None else []
        meant = [t for t in ringing if timer_id in ("", t.timer_id)]
        if deps.timers is None or not meant:
            if timer_id:  # a friend was quicker, or it had rung for long enough
                if deps.timers is not None:
                    deps.timers.seen(timer_id)
                return ActionResult(True, "os", observed={"say": "Timer stopped"})
            return ActionResult(False, "os", "No timer is ringing.", "unsupported")
        if minutes > MAX_TIMER_MIN:  # it goes on ringing: nobody has a new one
            return ActionResult(False, "os", TOO_LONG, "unsupported")
        if minutes > 0 and len(deps.timers.list()) >= MAX_TIMERS:
            return ActionResult(False, "os", TOO_MANY, "unsupported")
        for each in meant:
            deps.timers.seen(each.timer_id)
        said = "Timers stopped" if len(meant) > 1 else bell_message(meant[0])
        if minutes > 0:
            old, alarm = meant[-1].label, is_alarm(meant[-1])
            label = how_long(minutes) if only_says_when(old) else old
            deps.timers.start(minutes, label, alarm=alarm)
            said = timer_message({"minutes": minutes, "label": label})
            said = f"Alarm again in {how_long(minutes)}" if alarm else said
        return ActionResult(True, "os", observed={"say": said})

    def no_timer(a: dict[str, str | int | float | bool]) -> ActionResult:
        name = str(a.get("named") or a.get("label") or a.get("kind") or "").lower()
        if name == "any":
            return ActionResult(False, "os", "There is no timer or alarm to cancel.", "unsupported")
        if a.get("kind") == "sleep" and not name.endswith("sleep"):
            name += " sleep"
        what = "alarm" if name == "alarm" else f"{name} {'alarm' if a.get('alarm') else 'timer'}"
        gone = f"There is no {what}." if name else "There is no timer running."
        return ActionResult(False, "os", gone, "unsupported")

    def cancel_every(timers: TimerService, a: dict[str, Any], off: bool = False) -> ActionResult:
        """ "Stop all timers", those that ring too. An alarm that is still to come stays: it wakes
        someone up. "All alarms" and "everything" stop those. ``off``: so was the shutdown."""
        kind, some = str(a.get("kind", "")), _named_timers(timers, a)
        stay = [] if kind else [t for t in some if is_alarm(t)]
        bells = [t for t in timers.ringing() if kind in ("", "any") or is_alarm(t)]
        meant = [t for t in some if t not in stay]
        for bell in bells if kind != "sleep" else []:
            timers.seen(bell.timer_id)
        timers.cancel(*(t.timer_id for t in meant))
        left = f"{len(stay)} alarms stay" if len(stay) > 1 else ""
        left = f"The {stay[0].label} alarm stays" if len(stay) == 1 else left
        if off:
            said = "Everything cancelled" if meant or bells else "Shutdown cancelled"
            return ActionResult(True, "os", observed={"say": f"{said}. {left}" if left else said})
        if not meant and (kind == "sleep" or not bells):
            gone = (
                f"There is no timer to cancel. {left}." if left else "There is no timer to cancel."
            )
            return ActionResult(False, "os", gone, "unsupported") if not kind else no_timer(a)
        return ActionResult(
            True, "os", observed={"say": f"Timers cancelled. {left}"} if left else {}
        )

    def cancel_timer(timers: TimerService, a: dict[str, Any]) -> ActionResult:
        """One timer: the one tapped, the one named, or the only one there is."""
        if timer_id := str(a.get("timer_id", "")):
            if timers.cancel(timer_id):
                return ActionResult(True, "os")
            return ActionResult(False, "os", "That timer is already over.", "unsupported")
        meant = _named_timers(timers, a)
        if a.get("kind") == "alarm":  # what is heard is meant before what is still to come
            rung = timers.ringing()
            bells = [t for t in rung if is_alarm(t)] or ([] if meant else rung)
            for bell in bells:
                timers.seen(bell.timer_id)
            if bells:
                return ActionResult(True, "os", observed={"say": bell_message(bells[-1])})
        if not meant:
            if "label" in a or "kind" in a:
                return no_timer(a)
            return ActionResult(False, "os", "There is no timer to cancel.", "unsupported")
        # two of the same length: the plain timer before the sleep timer, the sooner first
        timers.cancel(min(meant, key=lambda t: (t.action != "notify", t.ends_at)).timer_id)
        return ActionResult(True, "os")

    async def set_power(action: PowerAction) -> ActionResult:
        """The countdown on the phones follows what Windows really does: a cancel that failed must
        not take away the row, and its button, while the PC goes on to shut down."""
        done = await deps.os_ctl.power(action)
        told = done.ok or done.fallback_reason == "nothing_to_cancel"
        if deps.timers is not None and told and action in ("shutdown", "cancel_shutdown"):
            deps.timers.shutting_down(action == "shutdown")
        return done

    async def choose_best(goal: str) -> ActionResult:
        """Open the result that fits what the user asked for, judged from the page's own list."""
        if not goal:
            return ActionResult(False, "dom", NOT_ABLE, "unsupported")
        items: list[Any] = []
        for attempt in range(3):  # results load a moment after the page does
            items = await deps.browser.list_items(30)
            if len(items) >= 3 or attempt == 2:
                break
            await asyncio.sleep(0.0 if deps.verify_delays_s == (0.0,) else 1.0)
        if not items:
            return ActionResult(False, "dom", "I could not see any results", "item_not_found")
        listing = " | ".join(f"{c.index}: {sanitize_untrusted(c.text, 90)}" for c in items)
        try:
            reply = await deps.router.complete(CHOOSER_SYSTEM, chooser_user_prompt(goal, listing))
            picked = json.loads(extract_json(reply.text)).get("index")
        except LLMError as exc:
            return ActionResult(False, "dom", brain_message(exc), "unsupported")
        except ValueError:
            return ActionResult(
                False, "dom", "I could not decide which result to open", "unsupported"
            )
        if not isinstance(picked, int) or not any(c.index == picked for c in items):
            return ActionResult(False, "dom", "None of the results look right", "item_not_found")
        return await deps.browser.click_item(index=picked)

    async def run_bookmark(a: dict[str, str | int | float | bool]) -> ActionResult:
        store = deps.bookmarks
        if store is None:
            return ActionResult(False, "os", "Saved pages are not set up here", "unsupported")
        action = str(a.get("action", "add"))
        if action == "add":
            snap = await deps.browser.snapshot()
            try:
                store.add(sanitize_untrusted(snap.title, 120), snap.url)
            except CannotSave as why:
                return ActionResult(False, "os", str(why), "unsupported")
            return ActionResult(True, "os")
        if a.get("current"):
            url = (await deps.browser.snapshot()).url
            found = next((b for b in store.items() if b.url == url), None)
        else:
            found = store.find(str(a.get("id") or a.get("name") or ""))
        if found is None:
            return ActionResult(False, "os", "I can not find that saved page", "item_not_found")
        if action == "remove":
            store.remove(found.id)
            return ActionResult(True, "os")
        return await deps.browser.open_saved(found.url)

    async def run_step(
        step: ActionStep,
        utterance: str = "",
        issued_by: str = "",
        plan: IntentPlan | None = None,
    ) -> ActionResult:
        a = step.args
        op = step.op
        if op == "navigate":
            if "query" in a:
                snap = await deps.browser.snapshot()
                if (
                    _is_web_page(snap.url)
                    and not on_media_site(snap.url)
                    and not _ASKED_TO_SEARCH.search(utterance)
                    # an ordinary page is left for a title, as from anywhere else
                    and (snap.is_playing or snap.duration_s or not _names_a_title(utterance))
                ):
                    # Playing "episode 5" must never yank the TV off the site it is showing.
                    offer = leave_offer(str(a["query"]), bool(a.get("play", True)))
                    return ActionResult(
                        False, "dom", LEAVE_PAGE_MESSAGE, "off_site", {"suggest": offer}
                    )
                return await deps.browser.search_and_play(
                    str(a["query"]), str(a.get("source", "youtube")), play=bool(a.get("play", True))
                )
            url = str(a.get("url", ""))
            if not url_allowed(url):  # LLM output is untrusted: only https media sites
                return ActionResult(False, "dom", CANNOT_OPEN, "blocked")
            after = plan.steps[plan.steps.index(step) + 1 :] if plan and step in plan.steps else []
            to_search = bool(after) and after[0].op == "page_search"
            return await deps.browser.navigate(url, to_search=to_search)
        if op == "media_key":
            return await run_media_key(a)
        if op == "volume_set":
            res = await deps.os_ctl.set_volume(int(a["level"]))
            if not res.ok and await level_now() is None:
                return ActionResult(False, "os", NO_SOUND, "unsupported")
            return res
        if op == "seek" and "to_s" in a:
            film_s = (await deps.browser.snapshot()).duration_s or 0.0
            if 0 < film_s < float(a["to_s"]):  # its very end would start the next one
                return ActionResult(
                    False, "dom", f"This one is only {clock_text(film_s)} long", "unsupported"
                )
            return await deps.browser.seek_to(max(0.0, float(a["to_s"])))
        if op == "seek":
            delta = int(a["delta_s"])
            if delta >= FAR_S:
                snap = await deps.browser.snapshot()
                left = (snap.duration_s or 0.0) - snap.position_s
                if snap.duration_s and delta > left:
                    said = f"Only {clock_text(max(0.0, left))} of this one is left"
                    return ActionResult(False, "dom", said, "unsupported")
            return await deps.browser.seek(delta)
        if op == "speed":
            if "rate" in a:
                return await deps.browser.set_speed(rate=float(a["rate"]))
            sped = await deps.browser.set_speed(delta=float(a.get("delta", 0.25)))
            if not sped.ok or "rate" not in sped.observed:
                return sped
            return ActionResult(
                True, sped.tier, observed={"say": f"Speed {sped.observed['rate']:g}x"}
            )
        if op in ("fullscreen", "close_ad"):
            return await deps.fullscreener.dom_js_tiers(op)
        if op == "close_tab":
            return await deps.browser.close_tab()
        if op == "click_text":
            wanted = str(a.get("text", "")).strip()
            if not may_click(step, plan, utterance):
                return ActionResult(False, "dom", "I only click on words you say", "blocked")
            return await deps.browser.click_text(wanted)
        if op == "web_search":
            query = str(a.get("query", "")).strip()
            film = await deps.browser.snapshot() if a.get("aside") else None
            if film is not None and (film.is_playing or film.duration_s):
                # a question asked during the film: the answer must not cover it unasked
                offer = {"label": "Search the web", "text": f"search the web for {query[:400]}"}
                return ActionResult(False, "dom", OVER_THE_FILM, "off_site", {"suggest": offer})
            return await deps.browser.open_search_tab(query, str(a.get("engine", "bing")))
        if op == "page_search":
            query = str(a.get("query", "")).strip()
            found = await deps.browser.page_search(query)
            if not found.ok and found.fallback_reason == "no_search_bar":
                # Ask, do not guess: offer a one-tap follow-up instead of opening tabs unasked.
                offer = {
                    "label": "Open a new tab and search YouTube",
                    "text": f"search for {query[:400]} on youtube in a new tab",  # contract: 500
                }
                return ActionResult(
                    False,
                    found.tier,
                    found.error or NO_SEARCH_BAR,
                    "no_search_bar",
                    {"suggest": offer},
                )
            return found
        if op == "subtitles":
            want = str(a.get("state", "toggle"))
            lang = str(a.get("lang") or deps.subtitle_lang)
            if deps.subtitles is not None:
                return await deps.subtitles.dom_tier(want, lang)
            return await deps.browser.set_subtitles(want, lang)
        if op == "browser_nav":
            action = str(a.get("action", ""))
            if action == "reopen_tab" and deps.reopen_tab is not None:
                return await deps.reopen_tab()
            if action not in BROWSER_NAV_ACTIONS:
                return ActionResult(False, "dom", NOT_ABLE, "unsupported")
            return await deps.browser.browser_action(action)
        if op == "sleep_display":
            return await deps.os_ctl.sleep_display()
        if op == "wake_display":
            return await deps.os_ctl.wake_display()
        if op == "power":
            action = str(a.get("action", ""))
            if action not in POWER_ACTIONS:
                return ActionResult(False, "os", NOT_ABLE, "unsupported")
            return await set_power(action)  # narrowed by the POWER_ACTIONS check
        if op == "open_url":
            url = str(a.get("url", ""))
            if not shared_url_allowed(url):
                return ActionResult(False, "dom", "I can only open web links", "blocked")
            return await deps.browser.open_saved(url)
        if op == "voice_pref":
            if deps.voice is None:
                return ActionResult(
                    False, "os", "Spoken replies are not set up here", "unsupported"
                )
            return deps.voice.apply(a)
        if op == "browser_pref":
            if deps.prefs is None:
                return ActionResult(
                    False, "os", "Browser settings are not set up here", "unsupported"
                )
            return ActionResult(True, "os", deps.prefs.apply(a))
        if op == "bookmark":
            return await run_bookmark(a)
        if op == "qr_control":
            if deps.qr_action is None:
                return ActionResult(False, "os", "There is no QR code on this TV", "unsupported")
            return await deps.qr_action(str(a.get("action", "toggle")), issued_by)
        if op == "show_qr":
            deps.show_qr()
            return ActionResult(True, "os")
        if op == "click_selector":
            if not on_media_site((await deps.browser.snapshot()).url):
                return ActionResult(False, "dom", ONLY_MEDIA_CLICKS, "blocked")
            return await deps.browser.click_selector(str(a["selector"]), step.timeout_ms)
        if op == "press_key":  # "press F11": the user's own words, never model output
            if not deps.remote_input:
                return ActionResult(False, "os", "Key presses are turned off on this PC", "blocked")
            key = str(a.get("key", "")).lower()
            mods = tuple(m for m in str(a.get("mods", "")).split("+") if m)
            if not key_combo_allowed(key, mods):
                return ActionResult(False, "os", "That key is not allowed", "blocked")
            return await deps.os_ctl.press_key(key, mods)
        if op == "key":
            keys = normalize_keys(str(a.get("keys", "")))
            if not key_allowed(keys):  # never let model output press arbitrary OS shortcuts
                return ActionResult(False, "os", "That key is not allowed", "blocked")
            return await deps.os_ctl.key_combo(*keys.split("+"))
        if op == "js_eval_allowlisted":
            return await deps.browser.eval_allowlisted(str(a.get("name", "")))
        if op == "wait_for":
            await asyncio.sleep(min(float(a.get("ms", 500)), 5000) / 1000)
            return ActionResult(True, "dom")
        if op == "timer_start":
            if deps.timers is None:
                return ActionResult(False, "os", "timers unavailable")
            until = minutes_until(str(a["at"]), datetime.now()) if "at" in a else None
            minutes = (until or 0.0) if "at" in a else float(a["minutes"])
            if until and not a.get("back"):  # "7:30": this morning's or this evening's
                rings = datetime.now() + timedelta(minutes=until, seconds=30)
                said_so, clock = str(a["at"]), which_half(str(a["at"]), rings)
                label = clock if str(a.get("label", said_so)) == said_so else a["label"]
                a = {**a, "at": clock, "label": label}
            if minutes <= 0:
                return ActionResult(False, "os", "A timer needs some time to run.", "unsupported")
            if minutes > MAX_TIMER_MIN:
                return ActionResult(False, "os", TOO_LONG, "unsupported")
            if "instead" in a:  # "make the alarm 8 am": the one there is
                by_clock = "at" in a or bool(a.get("alarm"))
                does, whose = a.get("action", "notify"), str(a["instead"])
                # (the one that turns the screen off is a sleep timer too)
                kinds = ("notify",) if does == "notify" else ("pause", "sleep_display")
                there = [t for t in deps.timers.list() if t.action in kinds]
                there = [t for t in there if is_alarm(t) == by_clock]
                if whose:
                    there = [there[i] for i in timers_called([t.label for t in there], whose)]
                if len(there) == 1:
                    old, span = there[0], str(a.get("at") or how_long(minutes))
                    plain = only_says_when(old.label)
                    deps.timers.set_left(old.timer_id, minutes, span if plain else old.label)
                    noun = "alarm" if by_clock else "timer"
                    kind = "sleep" if does == "pause" else "" if plain else old.label
                    title = f"{kind} {noun}".strip()
                    news = f"{title[0].upper()}{title[1:]} changed to {span}"
                    return ActionResult(True, "os", observed={"say": news})
                if a.get("must") and not there:
                    return no_timer({"label": whose, "alarm": True} if whose else {"kind": "alarm"})
                if a.get("must"):
                    return ActionResult(False, "os", f"{WHICH_ALARM} {a['at']}”.", "unsupported")
            if len(deps.timers.list()) >= MAX_TIMERS:
                return ActionResult(False, "os", TOO_MANY, "unsupported")
            deps.timers.start(
                minutes,
                str(a.get("label", "timer")),
                str(a.get("action", "notify")),
                alarm=bool("at" in a or a.get("alarm")),
            )
            return ActionResult(True, "os", observed={"say": timer_message(a)} if until else {})
        if op == "timer_add":
            meant = _named_timers(deps.timers, a) if deps.timers is not None else []
            meant.sort(key=lambda t: (t.action != "notify", t.ends_at))  # as for cancelling one
            if deps.timers is not None and not meant:  # the one that rings
                rung = deps.timers.ringing()
                called = timers_called([t.label for t in rung], str(a.get("label", "")))
                if a.get("kind") == "alarm":
                    called = [i for i, t in enumerate(rung) if is_alarm(t)]
                if called:
                    return stop_bell(rung[called[-1]].timer_id, float(a["minutes"]))
            if deps.timers is None or not meant:
                return no_timer(a)
            try:
                timer, minutes = meant[0], float(a["minutes"])
                if a.get("total"):  # one called by its length gets the new one for a name
                    plain = only_says_when(timer.label)
                    label = how_long(minutes) if plain else timer.label
                    deps.timers.set_left(timer.timer_id, minutes, label)
                else:
                    deps.timers.extend(timer.timer_id, minutes)
                if a.get("kind") == "sleep":  # or a reminder whose name ends so: "go to sleep"
                    named = f"{a.get('label', '')} sleep timer".strip()
                    if timer.action == "notify":
                        named = f"{timer.label} {'alarm' if is_alarm(timer) else 'timer'}".lower()
                    return ActionResult(True, "os", observed={"say": more_message(a, named)})
                if is_alarm(timer):
                    name = f"{a['label']} alarm" if "label" in a else "alarm"
                    return ActionResult(True, "os", observed={"say": more_message(a, name)})
                if not {"label", "kind"} & set(a):  # nobody said which one it is
                    name = "" if only_says_when(timer.label) else timer.label.lower()
                    kind = {"pause": "sleep", "sleep_display": "screen"}.get(timer.action, name)
                    said = more_message(a, f"{kind} timer".strip())
                    return ActionResult(True, "os", observed={"say": said})
            except ValueError:
                return ActionResult(False, "os", TOO_LONG, "unsupported")
            return ActionResult(True, "os")
        if op == "timer_cancel":
            if deps.timers is None:
                return ActionResult(False, "os", "timers unavailable")
            if a.get("timer_id") == SHUTDOWN_TIMER:
                return await set_power("cancel_shutdown")
            if not a.get("every"):
                return cancel_timer(deps.timers, a)
            counting = any(t.timer_id == SHUTDOWN_TIMER for t in deps.timers.list())
            may = a.get("kind") == "any" and not deps.is_guest(issued_by)
            off = counting and may and (await set_power("cancel_shutdown")).ok
            return cancel_every(deps.timers, a, off)
        if op == "timer_seen":
            return stop_bell(str(a.get("timer_id", "")), float(a.get("minutes", 0.0)))
        if op == "time_left":
            return await time_left(a)
        if op == "whats_playing":
            snap = await deps.browser.snapshot()
            app = await deps.media_apps.current() if deps.media_apps is not None else None
            if app is not None and app.is_playing and not snap.is_playing:
                said = f"Playing now: {app.display_title}, in {app.app}"
            elif snap.is_playing:
                said = f"Playing now: {sanitize_untrusted(snap.title, 200)}"
            elif app is not None and not snap.duration_s:
                said = f"Paused: {app.display_title}, in {app.app}"
            elif snap.duration_s and snap.title:
                said = f"Paused: {sanitize_untrusted(snap.title, 200)}"
            else:
                said = "Nothing is playing right now"
            return ActionResult(True, "dom", observed={"say": said})
        if op == "choose":
            return await choose_best(str(a.get("goal", "")).strip())
        if op == "click_item":
            # Index/episode/text pick from the list the browser itself reported: the model never
            # supplies a selector, so this is allowed on any web page (not only media sites).
            if not _is_web_page((await deps.browser.snapshot()).url):
                return ActionResult(False, "dom", "There is no web page to click on", "off_site")
            picks: dict[str, Any] = {}
            for key in ("index", "episode", "result"):
                if key in a:
                    picks[key] = int(a[key])
            if "text" in a:
                picks["text"] = str(a["text"])
            if not picks:
                return ActionResult(False, "dom", NOT_ABLE, "unsupported")
            return await deps.browser.click_item(**picks)
        if op == "vision_click":
            if not on_media_site((await deps.browser.snapshot()).url):
                return ActionResult(False, "dom", ONLY_MEDIA_CLICKS, "blocked")
            return ActionResult(False, "dom", "vision-only step", "vision_only")
        return ActionResult(False, "dom", NOT_ABLE, "unsupported")

    async def level_now() -> tuple[int, bool] | None:
        try:
            return await deps.os_ctl.get_volume()
        except Exception:  # no sound output: the keys still did what they could
            return None

    async def settled_level(was: tuple[int, bool]) -> tuple[int, bool] | None:
        """The volume keys work a moment after they are pressed: wait until the level has moved
        and stands still, but not for long (at 0 or 100 it does not move)."""
        last = await level_now()
        for _ in range(6):
            if last is None or last[0] in (0, 100):
                break
            await asyncio.sleep(VOLUME_LOOK_S)
            now = await level_now()
            if now == last and now != was:
                break
            last = now
        return last

    async def run_media_key(a: dict[str, str | int | float | bool]) -> ActionResult:
        key = str(a["key"])
        if key in BROWSER_MEDIA:
            cmd = cast(AppCommand, key)
            apps = deps.media_apps
            app = await apps.current() if apps is not None else None
            if (
                apps is not None
                and app is not None
                and app.is_playing
                and not (await deps.browser.snapshot()).is_playing
            ):  # Spotify is playing and the TV tab is not: the button is meant for Spotify
                res = await apps.command(cmd)
                if res.ok:
                    return res
            res = await deps.browser.media_command(cmd)
            if res.ok:
                return res
            via_edge = getattr(apps, "browser_command", None)
            if via_edge is not None and cmd in ("next", "prev"):
                # no skip button in the TV tab: Edge's own media session, as the keyboard's keys
                # would (YouTube Music in another tab, a player that only handles media keys)
                skipped: ActionResult = await via_edge(cmd)
                if skipped.ok:
                    return skipped
            if apps is not None and app is not None:  # nothing in the tab: the open app
                via_app = await apps.command(cmd)
                if via_app.ok:
                    return via_app
            if key not in OS_FALLBACK_KEYS:
                return res
            if key == "play_pause" and apps is not None and app is None:
                return res  # Windows knows of no player: the key would do nothing, and say it did
            return await deps.os_ctl.press_media_key(OS_FALLBACK_KEYS[key])  # OS media key fallback
        if key == "mute":
            wanted = str(a.get("state", "toggle"))
            now_at = await level_now()
            if now_at is None:
                return ActionResult(False, "os", NO_SOUND, "unsupported")
            _, muted = now_at
            if wanted == "toggle" or (wanted == "on") != muted:
                pressed = await deps.os_ctl.press_media_key("mute")
                return replace(pressed, observed={"muted": not muted})
            return ActionResult(True, "os")
        was = await level_now() if key in ("vol_up", "vol_down") else None
        result = ActionResult(True, "os")
        for _ in range(max(1, min(int(a.get("repeat", 1)), 25))):
            result = await deps.os_ctl.press_media_key(key)  # type: ignore[arg-type]
            if not result.ok:
                return result
        if was is not None and (now := await settled_level(was)) is not None:
            said = f"Volume {now[0]}%{', still muted' if now[1] else ''}"
            return replace(result, observed={**result.observed, "say": said})
        return result

    @node("dom_executor")
    async def dom_executor(state: AgentState, span: Span) -> dict[str, Any]:
        assert state.plan is not None
        steps = state.plan.steps
        if state.cursor == 0 and deps.is_guest(state.issued_by):
            refusal = guest_refusal([(s.op, dict(s.args)) for s in steps])
            if refusal is not None:
                span.set_attribute("cj.guest_refused", True)
                if refusal == GUEST_REFUSAL:
                    refusal = guest_words()
                return {"status": "failed", "final_message": refusal}
        outcomes = list(state.outcomes)
        cursor, tier_used = state.cursor, state.tier_used
        while cursor < len(steps):
            step = steps[cursor]
            started = time.perf_counter()
            with tele.span("executor.step", attributes={"cj.op": step.op}) as step_span:
                res = await run_step(step, state.utterance, state.issued_by, state.plan)
                step_span.set_attribute("cj.tier", res.tier)
                if not res.ok:
                    step_span.set_attribute("cj.fallback_reason", res.fallback_reason)
                    step_span.set_error(res.error or "step failed")
            outcomes.append(
                StepOutcome(
                    step_index=cursor,
                    tier=res.tier,
                    ok=res.ok,
                    error=res.error,
                    reason=res.fallback_reason,
                    latency_ms=(time.perf_counter() - started) * 1000,
                    observed=res.observed,
                )
            )
            if res.ok:
                cursor += 1
                tier_used = res.tier
                continue
            # A page opened by an earlier step may still be loading its player: try that once more.
            no_media = res.fallback_reason == "no_media" and (cursor == 0 or state.attempts > 0)
            if res.fallback_reason in TERMINAL_REASONS or no_media:
                # Retrying cannot help (and recovery would reload the page): tell the user why.
                return {
                    "cursor": cursor,
                    "outcomes": outcomes,
                    "status": "failed",
                    "final_message": res.error or FAIL_MESSAGE,
                    "suggest": res.observed.get("suggest"),
                }
            if step.op in VISION_ELIGIBLE and res.fallback_reason != "blocked":
                return {
                    "cursor": cursor,
                    "outcomes": outcomes,
                    "needs_vision": True,
                    "fallback_reason": res.fallback_reason,
                    "status": "vision",
                }
            return {
                "cursor": cursor,
                "outcomes": outcomes,
                "status": "verifying",
                "tier_used": tier_used,
            }
        return {
            "cursor": cursor,
            "outcomes": outcomes,
            "status": "verifying",
            "tier_used": tier_used,
            "needs_vision": False,
        }

    @node("vision_fallback")
    async def vision_fallback(state: AgentState, span: Span) -> dict[str, Any]:
        assert state.plan is not None
        step = state.plan.steps[state.cursor]
        span.set_attribute("cj.fallback_reason", state.fallback_reason)
        started = time.perf_counter()
        if step.op in ("fullscreen", "close_ad"):
            res = await deps.fullscreener.vision_tier(step.op)
        elif step.op == "subtitles" and deps.subtitles is not None:
            res = await deps.subtitles.vision_tier(
                str(step.args.get("state", "toggle")),
                str(step.args.get("lang") or deps.subtitle_lang),
            )
            if not res.ok:  # a missing control will not appear on a retry: say so now
                missed = StepOutcome(
                    step_index=state.cursor,
                    tier="vision",
                    ok=False,
                    error=res.error,
                    reason=res.fallback_reason,
                    latency_ms=(time.perf_counter() - started) * 1000,
                )
                return {
                    "outcomes": [*state.outcomes, missed],
                    "needs_vision": False,
                    "status": "failed",
                    "final_message": NO_SUBTITLES,
                }
        elif not (
            step.op == "click_text" and may_click(step, state.plan, state.utterance)
        ) and not on_media_site((await deps.browser.snapshot()).url):
            res = ActionResult(False, "vision", ONLY_MEDIA_CLICKS, "blocked")
        else:
            target = str(
                f"the text '{step.args['text']}'"
                if step.op == "click_text"
                else None
                or step.args.get("target")
                or step.args.get("description")
                or step.args.get("selector", "")
            )
            point = await deps.grounder.ground(target)
            if point is None:
                res = ActionResult(False, "vision", "target not found by VLM", "vlm_not_found")
            else:
                clicked = await deps.os_ctl.click(point.x, point.y)
                res = ActionResult(clicked.ok, "vision", clicked.error)
        outcomes = [
            *state.outcomes,
            StepOutcome(
                step_index=state.cursor,
                tier="vision",
                ok=res.ok,
                error=res.error,
                reason=res.fallback_reason,
                latency_ms=(time.perf_counter() - started) * 1000,
            ),
        ]
        if res.ok:
            return {
                "cursor": state.cursor + 1,
                "outcomes": outcomes,
                "needs_vision": False,
                "tier_used": "vision",
                "status": "executing",
            }
        if state.fallback_reason == "text_not_found" and res.fallback_reason == "vlm_not_found":
            # Neither the page nor the picture has those words: say so instead of reloading it.
            return {
                "outcomes": outcomes,
                "needs_vision": False,
                "status": "failed",
                "final_message": state.outcomes[-1].error or FAIL_MESSAGE,
            }
        return {"outcomes": outcomes, "needs_vision": False, "status": "verifying"}

    async def check_predicate(predicate: str, plan: IntentPlan) -> VerifyResult:
        snap = await deps.browser.snapshot()
        observed: dict[str, Any] = {
            "is_playing": snap.is_playing,
            "is_fullscreen": snap.is_fullscreen,
            "ad_showing": snap.ad_showing,
        }
        passed: bool
        if predicate in ("video_playing", "paused"):
            want_playing = predicate == "video_playing"
            passed = (snap.is_playing is True) == want_playing
            if not passed and deps.media_apps is not None and snap.is_playing is not True:
                app = await deps.media_apps.current()  # the button may have gone to Spotify
                passed = app is not None and app.is_playing == want_playing
                observed["app_playing"] = app.is_playing if app is not None else None
        elif predicate == "is_fullscreen":
            passed = snap.is_fullscreen
        elif predicate == "no_ad":
            passed = not snap.ad_showing
        elif predicate in ("volume_set", "muted", "unmuted"):
            level, muted = await level_now() or (-100, False)
            observed.update(volume=level, muted=muted)
            if predicate == "volume_set":
                want = next(
                    (int(s.args["level"]) for s in plan.steps if s.op == "volume_set"), level
                )
                passed = abs(level - want) <= 2
            else:
                passed = muted if predicate == "muted" else not muted
        elif predicate == "navigated":
            passed = bool(snap.url)
        else:
            passed = True  # unknown predicates never block a command
        return VerifyResult(passed=passed, predicate=predicate, observed=observed)

    async def toggled_message(state: AgentState) -> str | None:
        """Play/pause is one key, and so is mute: say which of the two it did. Play/pause only for
        the TV's own tab, which answers at once; other apps report a moment later, too late to be
        sure."""
        steps = state.plan.steps if state.plan is not None else []
        if len(steps) == 1 and state.outcomes and "say" in state.outcomes[-1].observed:
            return str(state.outcomes[-1].observed["say"])
        if len(steps) == 1 and state.outcomes and "muted" in state.outcomes[-1].observed:
            return "Muted" if state.outcomes[-1].observed["muted"] else "Sound on"
        if len(steps) != 1 or steps[0].args.get("key") != "play_pause":
            return None
        if not state.outcomes or state.outcomes[-1].tier not in ("dom", "js"):
            return None
        return "Playing" if (await deps.browser.snapshot()).is_playing else "Paused"

    def with_level(state: AgentState, plan: IntentPlan) -> str:
        """ "Volume 44%, then paused": how loud it is now, also among other things."""
        said = success_message(plan)
        levels = (str(o.observed.get("say", "")) for o in state.outcomes)
        level = next((x for x in levels if x.startswith("Volume ")), "")
        return re.sub(r"^volume(?=,)", level, said, flags=re.IGNORECASE) if level else said

    @node("post_action_verifier")
    async def post_action_verifier(state: AgentState, span: Span) -> dict[str, Any]:
        assert state.plan is not None
        plan = state.plan
        if state.status == "failed":  # the executor already ended the command with a message
            return {}
        if state.cursor < len(plan.steps):
            result = VerifyResult(passed=False, predicate="execution_incomplete")
        else:
            predicate = next((s.expect for s in reversed(plan.steps) if s.expect), None)
            if predicate is None:
                result = VerifyResult(passed=True, predicate="none")
            else:
                result = await check_predicate(predicate, plan)
                for delay in deps.verify_delays_s[1:]:  # state often lags the action by a moment
                    if result.passed:
                        break
                    await asyncio.sleep(delay)
                    result = await check_predicate(predicate, plan)
        span.set_attribute("cj.verify_passed", result.passed)
        span.set_attribute("cj.verify_predicate", result.predicate)
        if result.passed:
            return {
                "verify": result,
                "status": "done",
                "final_message": await toggled_message(state) or with_level(state, plan),
                "tier_used": _overall_tier(state.outcomes),
            }
        terminal = state.attempts >= state.max_attempts
        return {
            "verify": result,
            "status": "failed" if terminal else "verifying",
            "final_message": FAIL_MESSAGE if terminal else None,
        }

    @node("recovery_node")
    async def recovery_node(state: AgentState, span: Span) -> dict[str, Any]:
        assert state.plan is not None
        last = state.outcomes[-1] if state.outcomes else None
        os_step_failed = last is not None and not last.ok and last.tier == "os"
        os_check_failed = state.verify is not None and state.verify.predicate in OS_PREDICATES
        steps = state.plan.steps
        missed = max((i for i, s in enumerate(steps) if s.expect), default=len(steps) - 1)
        tried = steps[state.cursor if state.cursor < len(steps) else missed].op
        if tried in ("fullscreen", "close_ad"):
            # Escape would close a player that lies over its page, and a reload would lose the film
            await deps.browser.refocus()
        elif not os_step_failed and not os_check_failed:
            await deps.browser.refocus()
            await deps.browser.dismiss_overlays()
            if state.attempts >= 1:
                await deps.browser.reload()
        if state.cursor < len(steps):  # this step did not work: go on from it
            plan, cursor = state.plan, state.cursor
        else:  # all ran, but one did not do what it should: only that one again, not the timer too
            again = [*steps[:missed], *steps[missed + 1 :], steps[missed]]
            plan, cursor = state.plan.model_copy(update={"steps": again}), len(steps) - 1
        return {
            "plan": plan,
            "attempts": state.attempts + 1,
            "cursor": cursor,
            "needs_vision": False,
            "verify": None,
            "status": "recovering",
        }

    # ------------------------------------------------------------------ edges

    def after_router(state: AgentState) -> str:
        return "dom_executor" if state.status == "executing" else END

    def after_executor(state: AgentState) -> str:
        return "vision_fallback" if state.needs_vision else "post_action_verifier"

    def after_vision(state: AgentState) -> str:
        assert state.plan is not None
        if state.status == "executing" and state.cursor < len(state.plan.steps):
            return "dom_executor"
        return "post_action_verifier"

    def after_verifier(state: AgentState) -> str:
        return "recovery_node" if state.status == "verifying" else END

    graph = StateGraph(AgentState)

    def add_node(name: str, fn: Callable[[AgentState], Awaitable[dict[str, Any]]]) -> None:
        # langgraph's overloads reject decorated closures that return partial-state dicts
        graph.add_node(name, fn)  # type: ignore[call-overload]

    add_node("intent_router", intent_router)
    add_node("dom_executor", dom_executor)
    add_node("vision_fallback", vision_fallback)
    add_node("post_action_verifier", post_action_verifier)
    add_node("recovery_node", recovery_node)
    graph.set_entry_point("intent_router")
    graph.add_conditional_edges("intent_router", after_router, ["dom_executor", END])
    graph.add_conditional_edges(
        "dom_executor", after_executor, ["vision_fallback", "post_action_verifier"]
    )
    graph.add_conditional_edges(
        "vision_fallback", after_vision, ["dom_executor", "post_action_verifier"]
    )
    graph.add_conditional_edges("post_action_verifier", after_verifier, ["recovery_node", END])
    graph.add_edge("recovery_node", "dom_executor")
    return graph.compile()


class AgentRunner:
    """Runs one command through the graph under a hard time ceiling."""

    def __init__(self, deps: AgentDeps, *, timeout_s: float = 25.0, max_attempts: int = 2) -> None:
        self._deps = deps
        self._graph = build_graph(deps)
        self._timeout_s = timeout_s
        self._max_attempts = max_attempts

    def set_progress(self, progress: ProgressFn) -> None:
        self._deps.progress = progress

    def _announce(
        self,
        req: CommandRequest,
        plan: IntentPlan | None,
        ok: bool,
        message: str,
        spoken: str | None = None,
    ) -> None:
        voice = self._deps.voice
        if voice is not None:
            voice.announce(kind=req.kind, plan=plan, ok=ok, message=message, spoken=spoken)

    async def _remember(
        self, req: CommandRequest, final: AgentState, ok: bool, ask: AskPrompt | None
    ) -> None:
        memory = self._deps.memory
        if memory is None or _FORGET.match(final.utterance.strip().strip(" .!?")):
            return
        title = ""
        with contextlib.suppress(Exception):  # runs after the time ceiling: bound it too
            title = (await asyncio.wait_for(self._deps.browser.snapshot(), 5.0)).title
        memory.record(
            req.device_id,
            final.utterance,
            final.plan,
            ok,
            final.final_message or FAIL_MESSAGE,
            title,
        )
        if ask is not None:
            memory.set_pending(req.device_id, ask.question, ask.choices)

    def initial_state(self, req: CommandRequest) -> AgentState:
        plan = plan_button(req.action, req.args) if req.kind == "button" and req.action else None
        utterance = f"button:{req.action}" if plan else (req.text or "")
        return AgentState(
            trace_id=new_trace_id(),
            command_id=req.command_id,
            utterance=utterance,
            issued_by=req.device_id,
            plan=plan,
            max_attempts=self._max_attempts,
        )

    async def run(self, req: CommandRequest) -> CmdResultPayload:
        state = self.initial_state(req)
        started = time.perf_counter()
        tele = self._deps.telemetry
        with tele.span(
            "cmd.lifecycle",
            trace_id=state.trace_id,
            attributes={
                "cj.command_id": req.command_id,
                "cj.device_id": req.device_id,
                "cj.kind": req.kind,
            },
        ) as span:
            try:
                async with asyncio.timeout(self._timeout_s):
                    raw = await self._graph.ainvoke(state, config={"recursion_limit": 40})
            except TimeoutError:
                span.set_error("timeout")
                self._announce(req, None, False, "That took too long.")
                return CmdResultPayload(
                    command_id=req.command_id,
                    ok=False,
                    message="That took too long.",
                    latency_ms=self._timeout_s * 1000,
                    reason="timeout",
                )
            final = raw if isinstance(raw, AgentState) else AgentState.model_validate(raw)
            ok = final.status == "done"
            spoken: str | None = None
            ask_prompt: AskPrompt | None = None
            if ok and (final.reply or final.ask):
                if final.ask:
                    ask_prompt = AskPrompt(
                        question=final.ask["question"] or "What do you mean?",
                        choices=final.ask["choices"],
                        listen=req.kind == "voice",
                    )
                spoken = " ".join(
                    t for t in (final.reply, ask_prompt.question if ask_prompt else None) if t
                )
                final = final.model_copy(update={"final_message": spoken})
            span.set_attribute("cj.tier", final.tier_used)
            span.set_attribute("cj.ok", ok)
            if not ok:
                span.set_error(final.final_message or "failed")
            if ok and spoken is None and _only_the_tv_knows(final.plan):
                spoken = final.final_message
            self._announce(req, final.plan, ok, final.final_message or FAIL_MESSAGE, spoken)
            await self._remember(req, final, ok, ask_prompt)
            return CmdResultPayload(
                command_id=req.command_id,
                ok=ok,
                message=final.final_message or FAIL_MESSAGE,
                tier_used=final.tier_used if ok else _overall_tier(final.outcomes),  # type: ignore[arg-type]
                latency_ms=(time.perf_counter() - started) * 1000,
                detail=("answer" if _only_told(final) else "") if ok else failure_detail(final),
                reason=None if ok else failure_reason(final),
                suggest=Suggestion(**final.suggest) if final.suggest else None,
                ask=ask_prompt,
            )
