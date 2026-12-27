"""Deterministic intent shortcuts: common commands never wait on an LLM."""

from __future__ import annotations

import re
from datetime import datetime, timedelta

from agent.state import ActionStep, Intent, IntentPlan
from contracts import QuickAction
from executors.subtitles import SPOKEN_LANGUAGES

_FILLER = re.compile(
    r"^(?:hey |ok |okay )?(?:(?:armrest|jarvis)[, ]+)?(?:please[, ]+)?"
    r"(?:(?:(?:can|could|would|will) you|let'?s|i (?:want|would like) to|i'd like to|i wanna) "
    r"(?:please )?)?"
)
_TRAILING = re.compile(r"[\s.!?,]+$")
_MEDIA_NOUN = r"(?: the| this)?(?: video| music| song| track| it)?"

_NUM = r"(\d{1,3})"


# Speech recognition spells the same thing several ways.
_SPOKEN_FIXES = (
    (re.compile(r"\byou tube\b"), "youtube"),
    (re.compile(r"\b(?:yt|y t) music\b"), "youtube music"),
    (re.compile(r"\byoutube[.,] music\b"), "youtube music"),
    (re.compile(r"\bnew tab[.,] and\b"), "new tab and"),
    (re.compile(r"^vol(?= (?:up|down|to|at|max|\d)|$)"), "volume"),
    (re.compile(r"(\d) ?([ap])\. ?m\b\.?"), r"\1 \2m"),  # as phones write "7 p.m."
    (re.compile(r"^((?:go )?(?:back|forward)|rewind|skip) (\d+) ?s$"), r"\1 \2 seconds"),
)


_CURLY = str.maketrans("\u2018\u2019\u02bc", "'''")


def straight(text: str) -> str:
    """Phones type a curly apostrophe by themselves: "don\u2019t" is "don't"."""
    return text.translate(_CURLY)


def normalize(utterance: str) -> str:
    text = straight(utterance).strip().lower()
    text = _FILLER.sub("", text)
    for pattern, fix in _SPOKEN_FIXES:
        text = pattern.sub(fix, text)
    text = _TRAILING.sub("", text).strip()
    return re.sub(r"(?:,? please)+$", "", text).strip()


def _plan(
    intent: Intent, steps: list[ActionStep], slots: dict[str, str | int | float] | None = None
) -> IntentPlan:
    return IntentPlan(
        intent=intent, confidence=1.0, slots=slots or {}, steps=steps, source="fastpath"
    )


def _media(key: str, expect: str | None = None, **args: str | int | bool) -> IntentPlan:
    return _plan(
        Intent.MEDIA_CONTROL, [ActionStep(op="media_key", args={"key": key, **args}, expect=expect)]
    )


def _volume_key(key: str, repeat: int = 5) -> IntentPlan:
    return _plan(Intent.VOLUME, [ActionStep(op="media_key", args={"key": key, "repeat": repeat})])


def _mute(state: str) -> IntentPlan:
    expect = {"on": "muted", "off": "unmuted"}.get(state)
    return _plan(
        Intent.VOLUME,
        [ActionStep(op="media_key", args={"key": "mute", "state": state}, expect=expect)],
    )


def _seek(delta: int) -> IntentPlan:
    return _plan(Intent.MEDIA_CONTROL, [ActionStep(op="seek", args={"delta_s": delta})])


def _seek_to(second: int) -> IntentPlan:
    return _plan(Intent.MEDIA_CONTROL, [ActionStep(op="seek", args={"to_s": second})])


def clock_text(seconds: float) -> str:
    """1543 -> "25:43"."""
    hours, rest = divmod(max(0, int(seconds)), 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


_UNIT = r"(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)"
_ONE_LENGTH = rf"(?:\d{{1,3}}(?:\.\d)? ?{_UNIT}|(?:an?|one) {_UNIT}|half an hour)"
_REST = rf"(?:(?:,? and|,)? (?:\d{{1,3}} ?{_UNIT}|a half))"
# "10 minutes", "an hour", "1 hour and 30 minutes", "an hour and a half"
_LENGTH = rf"(?:{_ONE_LENGTH}{_REST}?)"
_UNIT_S = {"h": 3600, "m": 60, "s": 1}


def how_long(minutes: float) -> str:
    """0.5 -> "30 seconds", 90 -> "1 hour 30 minutes"."""
    left, said = round(minutes * 60), []
    for size, name in ((3600, "hour"), (60, "minute"), (1, "second")):
        count, left = divmod(left, size)
        if count:
            said.append(f"{count} {name}{'' if count == 1 else 's'}")
    return " ".join(said)


# "7 pm", "7:30", "19.45", "noon"; after "at" a number alone will do.
_CLOCK = r"(?:\d{1,2}(?:[:.]\d{2})? ?[ap]\.?m\.?|\d{1,2}[:.]\d{2}|\d{1,2} o'?clock|noon|midnight)"


def minutes_until(clock: str, now: datetime) -> float | None:
    """From now to the next time the clock says that. "7:30" is the morning or the evening,
    whichever comes first."""
    clock = {"noon": "12 pm", "midnight": "12 am"}.get(clock, clock)
    m = re.fullmatch(r"(\d{1,2})(?:[:.](\d{2}))?(?: ?([ap])\.?m\.?| o'?clock)?", clock)
    if m is None:
        return None
    hour, minute, half = int(m[1]), int(m[2] or 0), m[3]
    if minute > 59 or hour > (12 if half else 23) or (half and hour == 0):
        return None
    if half:
        hour = hour % 12 + (12 if half == "p" else 0)
    either = not half and 1 <= hour <= 12
    at = now.replace(hour=hour % 12 if either else hour, minute=minute, second=0, microsecond=0)
    while at <= now:
        at += timedelta(hours=12 if either else 24)
    return (at.timestamp() - now.timestamp()) / 60  # (the clocks may change in between)


def _same_clock(label: str, said: str) -> bool:
    """Whether "7", "7:00" or "19:00" may mean the alarm called "7 pm"."""

    def read(clock: str) -> tuple[int, int, str] | None:
        if minutes_until(clock, datetime(2000, 1, 1)) is None:
            return None
        clock = {"noon": "12 pm", "midnight": "12 am"}.get(clock, clock)
        hour, minute = (int(n) for n in (*re.findall(r"\d+", clock), "0")[:2])
        half = re.search(r"[ap](?=\.?m)", clock)
        late = "p" if hour > 12 else "a" if hour == 0 else ""
        return hour % 12, minute, half[0] if half else late

    one, other = read(label.lower()), read(said.lower())
    if one is None or other is None or one[:2] != other[:2]:
        return False
    return one[2] == other[2] or not (one[2] and other[2])


def _length(said: str) -> tuple[float, str] | None:
    """The minutes and the name of a length; a number alone is minutes."""
    if re.fullmatch(r"\d{1,3}", said):
        said = f"{said} minutes"
    m = re.fullmatch(rf"(\d{{1,3}}\.\d) ?({_UNIT})", said)
    if m:  # "1.5 hours"
        minutes = float(m.group(1)) * _UNIT_S[m.group(2)[0]] / 60
        return minutes, how_long(minutes)
    m = re.fullmatch(rf"(\d{{1,3}}) ?({_UNIT})", said)
    if m:
        amount, size = int(m.group(1)), _UNIT_S[m.group(2)[0]]
        plural = "s" if m.group(2) in ("hour", "minute", "second") and amount != 1 else ""
        return amount * size / 60, f"{amount} {m.group(2)}{plural}"
    if said == "half an hour":
        return 30.0, how_long(30)
    m = re.fullmatch(
        rf"(\d{{1,3}}|an?|one) ?({_UNIT})(?:(?:,? and|,)? (?:(\d{{1,3}}) ?({_UNIT})|a half))?", said
    )
    if m is None:
        return None
    size = _UNIT_S[m.group(2)[0]]
    total = (int(m.group(1)) if m.group(1).isdigit() else 1) * size
    if m.group(3):
        smaller = _UNIT_S[m.group(4)[0]]
        if smaller >= size:  # "10 minutes and 20 minutes" is not one length
            return None
        total += int(m.group(3)) * smaller
    elif said.endswith("a half"):
        total += size // 2
    return total / 60, how_long(total / 60)


def same_timer(label: str, said: str) -> bool:
    """Whether "10 minute" or "1 hour" is the timer called "10 minutes" or "60 minutes"."""
    label, said = label.lower(), said.lower()
    if label.removesuffix("s") == said.removesuffix("s"):
        return True
    one, other = _length(label), _length(_digits(said))
    return one is not None and other is not None and one[0] == other[0]


def rings_by_the_clock(label: str) -> bool:
    """An alarm's name says when it rings: "7 pm"."""
    return minutes_until(label.lower(), datetime(2000, 1, 1)) is not None


def only_says_when(label: str) -> bool:
    """ "10 minutes", "7 pm" and "noon" are no names: they change when the timer does."""
    return label[:1].isdigit() or rings_by_the_clock(label)


def clock_name(at: datetime, like: str) -> str:
    """What an alarm is called that now rings at ``at``, written as it was: "7 pm" -> "7:05 pm"."""
    like, minutes = like.lower(), f":{at.minute:02d}"
    if like in ("noon", "midnight") or like.endswith("m"):
        return (
            f"{at.hour % 12 or 12}{minutes if at.minute else ''} {'pm' if at.hour > 11 else 'am'}"
        )
    hour = re.match(r"\d+", like)  # "7:30", "7.30", "7 o'clock"
    whole_day = hour is None or not 1 <= int(hour[0]) <= 12
    return f"{at.hour if whole_day else at.hour % 12 or 12}{minutes}"


def which_half(clock: str, at: datetime) -> str:
    """ "7:30" is the morning or the evening, whichever comes first: "7:30 am". An alarm says which.
    "19:30" is left as it is."""
    bare = re.fullmatch(r"(\d{1,2})(?::\d{2})?", clock)
    return clock_name(at, "noon") if bare and 1 <= int(bare[1]) <= 12 else clock


def timers_called(labels: list[str], said: str) -> list[int]:
    """Which of these timers "the pasta timer" or "the 7 alarm" means. A time of day may leave
    out what only one alarm fits: "7" is "7 pm" when there is no "7 am"."""
    exact = [i for i, label in enumerate(labels) if same_timer(label, said)]
    near = [i for i, label in enumerate(labels) if _same_clock(label, _digits(said))]
    return exact or (near if len(near) == 1 else [])


_SMALL = [
    *("two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"),
    *("thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"),
]
_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_NUMBER_WORDS = re.compile(
    rf"\b(?:({'|'.join(_TENS)})(?:[ -](one|{'|'.join(_SMALL[:8])}))?|({'|'.join(_SMALL)})"
    r"|(?:(?:a|one) )?(hundred))\b"
)


def _digits(t: str) -> str:
    """ "twenty five minutes" -> "25 minutes". A "one" alone is left: "the second one"."""

    def number(m: re.Match[str]) -> str:
        tens, ones, small, _hundred = m.groups()
        if tens:
            unit = 0 if not ones else 1 if ones == "one" else _SMALL.index(ones) + 2
            return str((_TENS.index(tens) + 2) * 10 + unit)
        return str(_SMALL.index(small) + 2) if small else "100"

    return _NUMBER_WORDS.sub(number, t)


def _timer(said: str, action: str, what: str = "", alarm: bool = False) -> IntentPlan | None:
    length = _length(said)
    if length is None:
        return None
    minutes, name = length
    args: dict[str, str | int | float | bool] = {
        "minutes": minutes,
        "label": what.capitalize() or name,
        "action": action,
        **({"alarm": True} if alarm else {}),
    }
    return _plan(Intent.TIMER, [ActionStep(op="timer_start", args=args)], {"minutes": minutes})


def _alarm(clock: str, action: str, what: str = "") -> IntentPlan | None:
    """A timer that ends when the clock says that."""
    if minutes_until(clock, datetime(2000, 1, 1)) is None:
        return None
    name = re.sub(
        r" ?([ap])\.?m\.?$", r" \1m", clock.replace(".", ":", 1 if clock[-1].isdigit() else 0)
    )
    name = re.sub(r"^(\d{1,2})(?: o'?clock)?$", r"\1:00", name)
    args: dict[str, str | int | float | bool] = {
        "at": name,
        "label": what.capitalize() or name,
        "action": action,
    }
    return _plan(Intent.TIMER, [ActionStep(op="timer_start", args=args)], {"at": name})


def _changed(plan: IntentPlan | None, name: str = "", must: bool = False) -> IntentPlan | None:
    """ "Make the alarm 8 am" changes the one there is. ``must``: it is never a new one."""
    if plan is not None:
        plan.steps[0].args.update({"instead": name, **({"must": True} if must else {})})
    return plan


_OFF = r"(?:cancel|stop|clear|delete|remove|end|turn off|switch off)"


def _cancel_timer(**which: str | bool) -> IntentPlan:
    return _plan(Intent.TIMER, [ActionStep(op="timer_cancel", args={**which})])


_RUNNING = (  # "the timer", "my pasta timer", "the 10 minute timer"
    r"(?:the |my |that )?(?:(?!(?:the|my|that|a|new|another)\b)"
    r"([a-z0-9]+(?: [a-z0-9]+){0,3}) )?(?:timer|alarm)"
)


def _said_alarm(t: str) -> dict[str, bool]:
    """ "The 20 minute alarm", when a timer has that name too: the alarm is meant first."""
    return {"alarm": True} if re.search(r"\balarm\b", t) else {}


def _this_one(name: str, t: str) -> dict[str, str | bool]:
    """The arguments for that timer: "sleep", "45 minutes sleep", "pasta", or just "the alarm"."""
    if not name:
        return {"kind": "alarm"} if re.search(r"\balarm\b", t) else {}
    label = re.sub(r" ?\bsleep$", "", name)
    if label != name and not (label and _said_alarm(t)):  # "the go to sleep alarm" is no such timer
        return {"kind": "sleep", **({"label": label} if label else {})}
    return {"label": name, **_said_alarm(t)}


# "5 more minutes", "add 5 minutes", "make it 5 minutes longer"
_SOME_MORE = re.compile(
    rf"(?:(?:add|give (?:me|it|us)|make it) )?(?:another |an extra )?(?P<n>{_LENGTH})"
    r"(?P<so>(?: more| longer| extra)?)(?: on it| to it)?"
)


def _more_time(t: str) -> float | None:
    """The minutes in "5 more minutes"; a length alone is a new timer."""
    longer = re.sub(rf"\b(?:more|extra) (?={_UNIT}\b)", "", t)
    m = _SOME_MORE.fullmatch(longer)
    if (
        m is None
        or (longer == t == m["n"])
        or (t.startswith("make it ") and longer == t and not m["so"])
    ):
        return None
    long = _length(m["n"])
    return long[0] if long else None


# A bare word is about what this TV itself has just begun: the minute before the PC shuts down...
_CALL_OFF = re.compile(
    r"(?:no[, ]+)*(?:no|nope|cancel|stop|abort|undo|wait|hold on|never ?mind|don'?t|do not|oops"
    r"|(?:cancel|stop|abort|undo) (?:it|that|this)|(?:don'?t|do not) do (?:it|that)"
    rf"|{_OFF} (?:the |that )?(?:timer|countdown))(?: (?:please|no|wait|stop))*"
)
# ...or a timer that rings
_QUIET = re.compile(
    r"(?:dismiss|silence|quiet|shush|shut up|stop (?:the )?(?:ringing|beeping|noise)|be quiet)"
    r"(?: (?:it|that|this))?"
)
_HEARD = re.compile(
    r"stop(?: (?:it|that|this))?|ok(?:ay)?|got it|i (?:heard|hear) (?:it|that|you)|all ?right"
    r"|(?:that'?s )?enough|done"
)
_SNOOZE = re.compile(
    r"(?:snooze|remind me again)(?: (?:it|that|this|(?:the |my )?(?:timer|alarm)))?"
    rf"(?: (?:for |in )?({_LENGTH}))?"
)
SNOOZE_MIN = 5.0
# A bare "stop" is about the bell for this long; then it is about the film again.
JUST_RANG_S = 120.0


def _seen(timer_id: str, minutes: float | None = None) -> IntentPlan:
    args: dict[str, str | int | float | bool] = {"timer_id": timer_id}
    if minutes is not None:
        args["minutes"] = minutes
    return _plan(Intent.TIMER, [ActionStep(op="timer_seen", args=args)])


def plan_moment(
    utterance: str,
    ringing: list[tuple[str, str]],
    rang_ago_s: float,
    running: bool,
    shutting_down: bool,
) -> IntentPlan | None:
    """What "stop" means while a timer rings, or the PC is about to shut down. ``ringing``: the
    id and the name of each, the latest last; ``running``: another timer still counts."""
    said = normalize(utterance)
    for t in dict.fromkeys((said, _digits(said))):  # "five more minutes" as well
        plan = _plan_moment(t, ringing, rang_ago_s, running, shutting_down)
        if plan is not None:
            return plan
    return None


def _plan_moment(
    t: str,
    ringing: list[tuple[str, str]],
    rang_ago_s: float,
    running: bool,
    shutting_down: bool,
) -> IntentPlan | None:
    if shutting_down and not (ringing and t in ("ok", "okay")) and _CALL_OFF.fullmatch(t):
        return _power("cancel_shutdown") if not running or "timer" not in t else None
    if not ringing:
        return None
    fresh = rang_ago_s < JUST_RANG_S
    every = "" if len(ringing) > 1 else ringing[0][0]
    if _QUIET.fullmatch(t) or (fresh and _HEARD.fullmatch(t)):
        return _seen(every)
    m = re.fullmatch(
        rf"(?:{_OFF}|dismiss|silence|mute|shut off) (?:(?:the|my|that|this) )?"
        r"(?:(?!all\b|every\b|both\b|the\b|sleep\b)([a-z0-9:]+(?: [a-z0-9]+){0,3}?) )?"
        r"(?:timer|alarm|bell)",
        re.sub(r"^(?:turn|switch|shut) (.*\b(?:timer|alarm|bell)) off$", r"turn off \1", t),
    )
    if m and m[1]:
        meant = timers_called([label for _, label in ringing], m[1])
        return _seen(ringing[meant[-1]][0]) if meant else None
    if m:
        return _seen(every) if fresh or not running else None
    if not running and re.fullmatch(
        rf"{_OFF} (?:(?:all|every|both) (?:the |my )?|the |my )?(?:timer|alarm)s?", t
    ):
        return _seen(every)
    m = _SNOOZE.fullmatch(t)
    long = _length(m[1]) if m and m[1] else None
    more = long[0] if long else SNOOZE_MIN if m else _more_time(t)
    if more is not None and (m or fresh or not running):
        return _seen(ringing[-1][0], more)
    return None


def _power(action: str) -> IntentPlan:
    return _plan(Intent.SYSTEM, [ActionStep(op="power", args={"action": action})])


_ORDINALS = {
    "first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5,
    "sixth": 6, "seventh": 7, "eighth": 8, "ninth": 9, "tenth": 10,
}  # fmt: skip
_ORD = rf"(\d{{1,3}})(?:st|nd|rd|th)|({'|'.join(_ORDINALS)})"
_PICK_VERB = r"(?:(?:play|watch|put on|open|start|click|select|choose|pick)(?: on)? )?"


def _seconds(m: re.Match[str], default: int) -> int:
    """ "30 seconds", "a minute", "2 mins" from groups (number, a/an/one, unit)."""
    if not (m.group(1) or m.group(2)):
        return default
    count = int(m.group(1)) if m.group(1) else 1
    return count * 60 if (m.group(3) or "s").startswith("m") else count


def _ordinal(m: re.Match[str], first_group: int) -> int:
    digits, word = m.group(first_group), m.group(first_group + 1)
    return int(digits) if digits else _ORDINALS[word]


def _pick_plan(**args: int) -> IntentPlan:
    return _plan(Intent.MEDIA_PLAY, [ActionStep(op="click_item", args=dict(args))])


def _ask(question: str, *choices: str) -> IntentPlan:
    """One more detail is needed. Each choice is a command of its own: a tap sends it."""
    args: dict[str, str | int | float | bool] = {
        "question": question,
        "choices": "|".join(choices),
    }
    return _plan(Intent.SYSTEM, [ActionStep(op="ask", args=args)])


_ASK_LOUD = "How loud?"
_ASK_SLEEP = "Pause the TV in how long?"
_ASK_TIMER = "How long should it run?"
_ASK_ALARM = "When should it ring?"
_AT_NIGHT = ("Turn off the screen", "Sleep timer 30 minutes", "Pause")
_HOW_LOUD = ("Volume 20", "Volume 40", "Volume 60", "Volume 80", "Mute")
_FULL_BLAST = ("Volume 60", "Volume 80", "Volume 100")  # to whoever asked for more than there is
_WHATS_PLAYING = re.compile(
    r"(?:what(?:'s|s| is)|what (?:song|video|movie|show) is)(?: this)?"
    r"(?: currently)? (?:playing|on)(?: right)?(?: now)?(?: on (?:the )?(?:tv|screen))?"
)


def _plan_question(t: str) -> IntentPlan | None:
    """Half a command ("set a timer", "volume") gets the question back instead of a refusal."""
    if _WHATS_PLAYING.fullmatch(t):
        return _plan(Intent.SYSTEM, [ActionStep(op="whats_playing")])
    if re.fullmatch(
        r"(?:what|which commands?|which words?) (?:can|could) (?:you|i|we) (?:do|say|ask|use)"
        r"(?: here| to you)?|what do you (?:do|understand)|help(?: me)?|commands|"
        r"how does (?:this|it) work",
        t,
    ):
        return _ask(
            "Say or type things like these:",
            "Play lofi on YouTube",
            "Pause",
            "Volume 30",
            "Open Netflix",
            "Turn on subtitles",
            "Set a sleep timer for 30 minutes",
        )
    m = re.fullmatch(
        r"(?:(?:set|start|add|make) )?(?:a |an |the |my )?(?:new )?(?:(sleep )?timer|alarm)", t
    )
    if m and t.endswith("alarm"):
        times = ("10 minutes", "30 minutes", "1 hour", "7 am", "8 am")
        return _ask(_ASK_ALARM, *(f"Set an alarm for {time}" for time in times))
    if m:
        name = "Sleep timer" if m.group(1) else "Timer"
        times = ("15 minutes", "30 minutes", "45 minutes", "1 hour", "2 hours")
        if not m.group(1):
            times = ("5 minutes", "10 minutes", "20 minutes", "30 minutes", "1 hour")
        asked = _ASK_SLEEP if m.group(1) else _ASK_TIMER
        return _ask(asked, *(f"{name} {time}" for time in times))
    if re.fullmatch(r"(?:(?:set|change|adjust) )?(?:the )?volume(?: to| level)?", t):
        return _ask(_ASK_LOUD, *_HOW_LOUD)
    return None


_ALL = ("cancel all timers", "cancel everything")
_CHOSEN_TIMER = re.compile(
    r"(?:cancel|add (?P<more>.+?) to) the (?P<name>.+?)(?P<asleep> sleep)? (?:timer|alarm)",
    re.IGNORECASE,
)


def _chosen_timer(choice: str) -> IntentPlan | None:
    """The timer a choice we offered names. Its name can be anything ("Take the pizza out of the
    oven"), so it is taken as it is and not read as words of a command."""
    m = _CHOSEN_TIMER.fullmatch(choice)
    if m is None or m["name"].lower() == "sleep":
        return plan_text(choice)
    name = m["name"]
    asleep: dict[str, str | bool] = {}
    if choice.lower().endswith(" alarm"):  # (one called "Go to sleep" is no sleep timer)
        name, asleep = name + (m["asleep"] or ""), {"alarm": True}
    elif m["asleep"]:
        asleep = {"kind": "sleep"}
    if m["more"] is None:
        return _cancel_timer(label=name, **asleep)
    more = _length(m["more"].lower())
    if more is None:
        return None
    args = {"minutes": more[0], "label": name, **asleep}
    return _plan(Intent.TIMER, [ActionStep(op="timer_add", args={**args})])


def plan_answer(question: str, choices: list[str], utterance: str) -> IntentPlan | None:
    """The words that answer a question just asked: "45 minutes" after "Pause the TV in how
    long?" is a sleep timer. None when they are something else: a command of its own."""
    t = normalize(utterance)
    said = _digits(re.sub(r"^(?:(?:make|set) it )?(?:(?:for|in|to|at|about) )?", "", t))
    if question.endswith(_ASK_LOUD) and re.fullmatch(r"\d{1,3}(?: percent|%)?", said):
        return plan_text(f"volume {said}")
    at = re.fullmatch(
        rf"(?:(?:make|set) it )?(?:for )?(?:at|until|till) ({_CLOCK}|\d{{1,2}})", _digits(t)
    )
    number = question == _ASK_ALARM and not at and re.fullmatch(r"\d{1,3}", said)
    soon = re.match(r"(?:(?:make|set) it )?in ", t)  # "in 5" is no hour
    if number and (soon or int(said) > 23 or f" {said} minutes" in " ".join(choices)):
        said += " minutes"  # no hour of the day
    if question == _ASK_ALARM and (_length(said) or re.fullmatch(_CLOCK, said)):
        return plan_text(f"set an alarm for {said}")
    if at and question in (_ASK_SLEEP, _ASK_TIMER, _ASK_ALARM):  # "at 7" is no length
        begin = "pause at" if question == _ASK_SLEEP else "alarm for"
        if plan := plan_text(f"{begin} {at[1]}"):
            return plan
    if question in (_ASK_SLEEP, _ASK_TIMER) and _length(said):
        return plan_text(f"{'sleep ' if question == _ASK_SLEEP else ''}timer {said}")
    if question in (_ASK_SLEEP, _ASK_TIMER) and re.fullmatch(_CLOCK, said):  # "at 7 pm"
        return plan_text(f"{'pause at' if question == _ASK_SLEEP else 'alarm for'} {said}")
    commands = [normalize(choice) for choice in choices]
    kinds = ("alarm", "timer") if _said_alarm(t) else ("timer", "alarm")  # the one said first
    offered = choices[commands.index(t)] if t in commands else ""
    if _CHOSEN_TIMER.fullmatch(offered):
        return _chosen_timer(offered)
    if commands and commands[0].startswith("add "):  # "Add 5 minutes to the pasta timer"
        which = re.sub(r"^(?:to )?(?:(?:the|my) )?|(?: one| timer| alarm)$", "", said)
        nth = len(commands) if which == "last" else _ORDINALS.get(which, 0)
        if 0 < nth <= len(commands):
            return _chosen_timer(choices[nth - 1])
        named = (
            i
            for kind in kinds
            for i, c in enumerate(commands)
            if c.endswith(f" the {which} {kind}")
        )
        return next((_chosen_timer(choices[i]) for i in named), None)
    if commands and commands[-1] in _ALL:
        if re.fullmatch(r"(?:all|both|every one|everything)(?: of them| timers)?", said):
            return plan_text(commands[-1])
        which = re.sub(r"^(?:(?:cancel|stop) )?(?:(?:the|my) )?", "", said)
        which = re.sub(r" (?:one|timer|alarm)$", "", which)
        for one in (f"cancel the {which} {kind}" for kind in kinds):
            if one in commands:
                return _chosen_timer(choices[commands.index(one)])
        if which == "sleep":
            return plan_text("cancel the sleep timer")
        each = choices[:-1]
        nth = len(each) if which == "last" else _ORDINALS.get(which, 0)
        if 0 < nth <= len(each):
            return _chosen_timer(each[nth - 1])
        named_so = [_CHOSEN_TIMER.fullmatch(c) for c in each]
        fits = timers_called([m["name"] if m else "" for m in named_so], which)
        if len(fits) == 1:
            return _chosen_timer(each[fits[0]])
        if length := _length(which):  # "10 minute": never a new timer
            return _cancel_timer(label=length[1], **_said_alarm(t))
    return None


def _search_plan(query: str, music: bool) -> IntentPlan:
    source = "ytmusic" if music else "youtube"
    return _plan(
        Intent.MEDIA_PLAY,
        [ActionStep(op="navigate", args={"query": query, "source": source, "play": False})],
        {"query": query},
    )


_SUBS = r"(?:subtitles?|closed captions?|captions?|cc)"
_LANG = "|".join(sorted(SPOKEN_LANGUAGES, key=len, reverse=True))


def _subtitles(state: str, lang: str | None = None) -> IntentPlan:
    args: dict[str, str | int | float | bool] = {"state": state}
    if lang:
        args["lang"] = SPOKEN_LANGUAGES[lang]
    return _plan(Intent.MEDIA_CONTROL, [ActionStep(op="subtitles", args=args)])


def _plan_subtitles(t: str) -> IntentPlan | None:
    """ "turn on subtitles", "subtitles off", "spanish subtitles", "captions in german"."""
    end = r"(?: please)?"
    if re.fullmatch(rf"(?:turn off|switch off|disable|hide|remove|stop)(?: the)? {_SUBS}{end}", t):
        return _subtitles("off")
    if re.fullmatch(rf"(?:(?:turn|switch) )?(?:the )?{_SUBS} off{end}", t):
        return _subtitles("off")
    on = r"(?:turn on|switch on|enable|show|display|put on|activate)"
    m = re.fullmatch(rf"{on}(?: the)?(?: ({_LANG}))? {_SUBS}(?: in ({_LANG}))?{end}", t)
    if m:
        return _subtitles("on", m.group(1) or m.group(2))
    m = re.fullmatch(
        rf"(?:(?:turn|switch) )?(?:the )?(?:({_LANG}) )?{_SUBS}(?: on)?(?: in ({_LANG}))?{end}", t
    )
    if m:
        lang = m.group(1) or m.group(2)
        return _subtitles("on" if lang or t.endswith(" on") else "toggle", lang)
    return None


def _browser(action: str) -> IntentPlan:
    return _plan(Intent.TAB, [ActionStep(op="browser_nav", args={"action": action})])


def _plan_browser(t: str) -> IntentPlan | None:
    """Tabs, history, reload and scrolling: "new tab" must never close one."""
    if re.fullmatch(r"(?:open |make |start |create |give me )?(?:a )?new tab(?: please)?", t):
        return _browser("new_tab")
    if re.fullmatch(
        r"(?:go back|back a page|navigate back|(?:go (?:back )?to )?(?:the )?previous page"
        r"|go back to (?:the )?(?:previous|last) page)",
        t,
    ):
        return _browser("back")
    if re.fullmatch(r"(?:go forward|forward a page|navigate forward|next page)", t):
        return _browser("forward")
    if re.fullmatch(r"(?:reload|refresh)(?: the| this)?(?: page| tab)?", t):
        return _browser("reload")
    if re.fullmatch(r"(?:next|switch to the next|go to the next) tab", t):
        return _browser("next_tab")
    if re.fullmatch(r"(?:previous|prev|last|switch to the previous|go to the previous) tab", t):
        return _browser("prev_tab")
    if re.fullmatch(
        r"(?:duplicate|clone|copy)(?: this| the(?: current)?)? tab"
        r"|(?:open|make) (?:a )?(?:copy|duplicate) of (?:this|the(?: current)?) tab",
        t,
    ):
        return _browser("duplicate_tab")
    if re.fullmatch(
        r"(?:re-?open|restore|bring back|undo clos(?:e|ing))(?: the| my| that| this)?"
        r"(?: last| previous| closed| last closed)? tab(?: (?:i|you|we) (?:just )?closed)?"
        r"|open the (?:last )?closed tab(?: again)?",
        t,
    ):
        return _browser("reopen_tab")
    m = re.fullmatch(r"(?:scroll|page) (up|down)(?: a (?:bit|little)| some| more| a lot)?", t)
    if m:
        return _browser(f"scroll_{m.group(1)}")
    return None


def _plan_page_actions(t: str) -> IntentPlan | None:
    """Search-only and "pick the Nth thing on this page": never leaves the current site."""
    site = r"(youtube music|yt music|youtube)"
    m = re.fullmatch(rf"(?:search|look up)(?: for)? (.+?) on {site} in a new tab", t)
    if m:  # the follow-up offered when the page has no search bar
        music = "music" in m.group(2) or m.group(2) == "yt music"
        return _plan(
            Intent.MEDIA_PLAY,
            [
                ActionStep(op="browser_nav", args={"action": "new_tab"}),
                *_search_plan(m.group(1), music).steps,
            ],
            {"query": m.group(1)},
        )
    if t.endswith(" in a new tab"):
        here = _plan_page_actions(t.removesuffix(" in a new tab"))
        if here is not None and here.steps[0].op == "navigate":
            return here.model_copy(update={"steps": [_NEW_TAB, *here.steps]})
        if here is not None and here.steps[0].op == "page_search":  # not on this page
            return _plan_page_actions(f"search the web for {here.slots['query']}")
        if here is not None and here.steps[0].op == "web_search":  # which opens its own
            return here
    engines = r"(google|bing|duckduckgo|edge|the web|the internet)"
    for pattern in (
        rf"(?:search|look up|find)(?: for)? (?P<q>.+?) (?:on|in|with|using) (?P<e>{engines})",
        rf"(?:search|look up) (?P<e>{engines}) for (?P<q>.+)",
        r"(?P<e>google) (?P<q>.+)",
    ):
        m = re.fullmatch(pattern, t)
        if m:  # by name: "google edge" looks for "edge", though that is an engine's word too
            query = m["q"].strip()
            engine = _ENGINE_NAMES[m["e"]]
            return _plan(
                Intent.NAVIGATE,
                [ActionStep(op="web_search", args={"query": query, "engine": engine})],
                {"query": query},
            )
    m = re.fullmatch(rf"(?:search|look up)(?: for)? (.+?) on {site}", t)
    if m:
        return _search_plan(m.group(1), "music" in m.group(2) or m.group(2) == "yt music")
    m = re.fullmatch(rf"(?:search (?:(?:on|in) )?|look (?:on|in) ){site} for (.+)", t)
    if m:
        return _search_plan(m.group(2), "music" in m.group(1) or m.group(1) == "yt music")
    others = "|".join(re.escape(n) for n in sorted(_OPEN_URLS, key=len, reverse=True))
    m = re.fullmatch(
        rf"(?:search (?:(?:on|in) )?|look (?:on|in) )(?P<s>{others}) for (?P<q>.+)", t
    ) or re.fullmatch(rf"(?:search(?: for)?|look up|find) (?P<q>.+) on (?P<s>{others})", t)
    if m:  # their own search: go there, then type into its search bar
        return _plan(
            Intent.NAVIGATE,
            [
                ActionStep(op="navigate", args={"url": _OPEN_URLS[m["s"]]}, expect="navigated"),
                ActionStep(op="page_search", args={"query": m["q"].strip()}),
            ],
            {"site": m["s"], "query": m["q"].strip()},
        )
    m = re.fullmatch(r"(?:search(?: for)?|look up) (.+)", t)
    if m:  # no site named: use the search bar of the page being shown
        query = m.group(1).strip()
        return _plan(
            Intent.NAVIGATE,
            [ActionStep(op="page_search", args={"query": query})],
            {"query": query},
        )

    ep = rf"(?:episode|ep\.?)(?: number)? ?{_NUM}"
    m = re.fullmatch(rf"{_PICK_VERB}(?:the )?{ep}(?: please)?", t)
    if m:
        return _pick_plan(episode=int(m.group(1)))
    m = re.fullmatch(rf"{_PICK_VERB}(?:the )?(?:{_ORD}) episode(?: please)?", t)
    if m:
        return _pick_plan(episode=_ordinal(m, 1))
    m = re.fullmatch(
        rf"{_PICK_VERB}(?:the )?(?:{_ORD})(?: one| result| video| link| item| song| track)?"
        r"(?: please)?",
        t,
    )
    if m and (m.group(1) or m.group(2)):
        return _pick_plan(result=_ordinal(m, 1))
    m = re.fullmatch(rf"{_PICK_VERB}(?:number|no\.?|#) ?{_NUM}(?: please)?", t)
    if m:
        return _pick_plan(result=int(m.group(1)))
    return None


_CLICK_NOT_TEXT = {"it", "that", "this", "there", "here", "screen", "the screen", "mouse", "button"}


def _plan_click_text(t: str) -> IntentPlan | None:
    """ "click on Season 1", "press Play", "tap the button that says Next": by what it says."""
    q = chr(34) + chr(39) + chr(8220) + chr(8221)
    m = re.fullmatch(
        r"(?:click|press|tap|hit|select|choose|touch)(?: on)?(?: the)?"
        r"(?: (?:button|link|option|tab|text|word|menu|dropdown|drop down))?"
        r"(?: (?:that |which )?(?:says|reads|called|named|labeled|labelled|with))?"
        rf"[ {q}]*(.+?)[ {q}]*"
        r"(?: (?:on|in) (?:the|this) (?:screen|page|tv))?(?: (?:button|link|option|tab))?"
        r"(?: please)?",
        t,
    )
    if m is None:
        return None
    text = m.group(1).strip()
    if text in _CLICK_NOT_TEXT or len(text) > 60:
        return None
    return _plan(
        Intent.NAVIGATE, [ActionStep(op="click_text", args={"text": text})], {"text": text}
    )


_ENGINE_NAMES = {
    "google": "google", "bing": "bing", "duckduckgo": "duckduckgo",
    "edge": "bing", "the web": "bing", "the internet": "bing",
}  # fmt: skip
_SITES = {"youtube music": "ytmusic", "youtube": "youtube"}
_SITE_URLS = {"youtube music": "https://music.youtube.com/", "youtube": "https://www.youtube.com/"}
# "open netflix": the home page of the sites people watch (the phone's Apps row sends these too)
_OPEN_URLS = {
    "netflix": "https://www.netflix.com/",
    "spotify": "https://open.spotify.com/",
    "disney plus": "https://www.disneyplus.com/", "disney+": "https://www.disneyplus.com/",
    "disney": "https://www.disneyplus.com/",
    "prime video": "https://www.primevideo.com/", "amazon prime": "https://www.primevideo.com/",
    "prime": "https://www.primevideo.com/",
    "twitch": "https://www.twitch.tv/", "plex": "https://app.plex.tv/",
    "crunchyroll": "https://www.crunchyroll.com/", "hulu": "https://www.hulu.com/",
    "max": "https://play.max.com/", "apple tv": "https://tv.apple.com/",
}  # fmt: skip
_NEW_TAB = ActionStep(op="browser_nav", args={"action": "new_tab"})


# Said without "open", a word with a dot is only taken for an address when it ends like one.
_ADDRESS_ENDS = (
    r"(?:[a-z]{2}|com|org|net|edu|gov|info|app|dev|live|video|film|stream|online|site|news|show"
    r"|movie|tube|games?|world|radio|music|club|shop|store|media|xyz)"
)
_ADDRESS = re.compile(
    r"(?:(?:(?P<opens>open(?: up)?|go to|visit|take me to|bring up|show(?: me)?|load|launch)|"
    r"play|watch|put on)(?: the)?(?: website| site| page)? )?"
    r"(?P<scheme>https?://)?(?P<host>(?:[a-z0-9-]+(?:\.| dot ))+" + _ADDRESS_ENDS + r")"
    r"(?P<rest>(?::\d{1,5})?(?:[/?#]\S*)?)(?: website| site)?(?: on the (?:tv|screen))?"
    r"(?P<tab> in a new tab)?",
    re.IGNORECASE,
)
_ANY_CASE_FILLER = re.compile(_FILLER.pattern, re.IGNORECASE)
_SITE_HOSTS = {
    re.sub(r"^https://(?:www|open|app|play)?\.?|/$", "", url): name
    for name, url in reversed([*_OPEN_URLS.items(), *_SITE_URLS.items()])
}


def _plan_address(utterance: str) -> IntentPlan | None:
    """ "open bbc.co.uk", "bbc dot co dot uk", or a pasted link: that page. As it was typed: what
    follows the host may depend on capitals."""
    said = _TRAILING.sub("", _ANY_CASE_FILLER.sub("", utterance.strip()))
    said = re.sub(r"(?:,? please)+$", "", said, flags=re.IGNORECASE)
    m = _ADDRESS.fullmatch(said)
    if m is None:
        return None
    host = m["host"].lower().replace(" dot ", ".")
    if re.search(r"\.[a-z0-9]\.", host) and not (m["scheme"] or m["rest"] or m["opens"]):
        return None  # "play will.i.am"
    tab = (m["tab"] or "").lower()
    name = _SITE_HOSTS.get(re.sub(r"^www\.", "", host))
    if name is not None and not m["rest"].strip("/"):
        return _plan_site(f"open {name}{tab}")
    url = f"{(m['scheme'] or 'https://').lower()}{host}{m['rest']}"
    go = ActionStep(op="open_url", args={"url": url})
    return _plan(
        Intent.NAVIGATE,
        [_NEW_TAB, go] if tab else [go],
        {"address": host.removeprefix("www.")},
    )


def _plan_site(t: str) -> IntentPlan | None:
    """ "play X on youtube music (in a new tab)" and "open youtube": the site is named, so
    leaving the current page is exactly what was asked for."""
    site = r"(youtube music|youtube)"
    m = re.fullmatch(
        rf"(?:play|put on|queue up|start)(?: some)? (.+?) (?:on|in|from|using|with) (?:the )?{site}"
        r"(?: (?:app|website|site))?( in a new tab)?",
        t,
    )
    if m:
        query, name = m.group(1).strip(), m.group(2)
        play = ActionStep(
            op="navigate",
            args={"query": query, "source": _SITES[name], "play": True},
            expect="video_playing",
        )
        steps = [_NEW_TAB, play] if m.group(3) else [play]
        return _plan(Intent.MEDIA_PLAY, steps, {"query": query, "site": name})
    if t in _SITE_URLS:
        t = f"open {t}"
    m = re.fullmatch(
        rf"(?:open|go to|launch|take me to|bring up|start)(?: up)?(?: the)? {site}"
        r"(?: (?:app|website|site|home ?page))?( in a new tab)?",
        t,
    )
    if m:
        name = m.group(1)
        go = ActionStep(op="navigate", args={"url": _SITE_URLS[name]}, expect="navigated")
        steps = [_NEW_TAB, go] if m.group(2) else [go]
        return _plan(Intent.NAVIGATE, steps, {"site": name})
    others = "|".join(re.escape(n) for n in sorted(_OPEN_URLS, key=len, reverse=True))
    if t in _OPEN_URLS and t != "max":  # "netflix" alone: what else could it mean?
        t = f"open {t}"
    m = re.fullmatch(
        rf"(?:open|go to|launch|take me to|bring up|start|put on)(?: up)?(?: the)? ({others})"
        r"(?: (?:app|website|site|home ?page))?( in a new tab)?",
        t,
    )
    if m:
        name = m.group(1)
        go = ActionStep(op="navigate", args={"url": _OPEN_URLS[name]}, expect="navigated")
        steps = [_NEW_TAB, go] if m.group(2) else [go]
        return _plan(Intent.NAVIGATE, steps, {"site": name})
    return None


# Sterling / Aurora are the names the phone shows; the older Jarvis / Friday still work when spoken.
_VOICE_NAMES = {
    "sterling": "british_male", "aurora": "british_female",
    "jarvis": "british_male", "british male": "british_male", "british": "british_male",
    "butler": "british_male", "friday": "british_female", "british female": "british_female",
    "chill": "us_male", "american male": "us_male", "us male": "us_male",
    "aria": "us_female", "american female": "us_female", "us female": "us_female",
}  # fmt: skip
_STYLE_NAMES = {
    "jarvis": "jarvis", "butler": "jarvis", "formal": "jarvis", "polite": "jarvis",
    "friendly": "friendly", "casual": "friendly", "chatty": "friendly",
    "brief": "brief", "short": "brief", "concise": "brief", "minimal": "brief",
}  # fmt: skip


def _voice(**args: str | int | float | bool) -> IntentPlan:
    return _plan(Intent.SYSTEM, [ActionStep(op="voice_pref", args=args)])


_AD = r"(?:ads?|ad ?block(?:ing|er)?|popups?|pop[- ]ups?|popup blocker|ad blocker)"


def _plan_browser_prefs(t: str) -> IntentPlan | None:
    """ "turn off pop-up protection" / "block pop-ups" / "allow popups": the phone's switch.

    The switch only closes tabs a site opens by itself and undoes redirects; it never blocks
    ads. The older "ad blocking" wording still works for people used to it.
    """
    blocker = (
        r"(?:ad ?block(?:ing|er)?|pop[- ]?up blocker|pop[- ]?up blocking|pop[- ]?up protection)"
    )
    allow = r"(?:allow|let|stop blocking) (?:all )?(?:ads?|pop[- ]?ups?)(?: through)?"
    if re.fullmatch(rf"(?:turn off|switch off|disable|stop|deactivate) (?:the )?{blocker}", t) or (
        re.fullmatch(allow, t)
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="browser_pref", args={"adblock": False})])
    if re.fullmatch(rf"(?:turn on|switch on|enable|start|activate) (?:the )?{blocker}", t) or (
        re.fullmatch(r"block (?:all )?(?:ads?|pop[- ]?ups?)", t)
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="browser_pref", args={"adblock": True})])
    return None


_SAVED = r"(?:bookmarks?|bookmarked|saved|favou?rites?|favou?rite)"


def _bookmark(**args: str | bool) -> IntentPlan:
    return _plan(Intent.SYSTEM, [ActionStep(op="bookmark", args=dict(args))])


def _plan_bookmarks(t: str) -> IntentPlan | None:
    """ "save this page", "open my bookmark netflix", "remove the bookmark for bbc"."""
    this = r"(?:this|the current|the open)(?: page| site| tab| link| website)?"
    mine = rf"(?:my |the )?{_SAVED}(?: pages| list)?"
    if re.fullmatch(rf"(?:save|bookmark|favou?rite|pin|keep) {this}(?: for later)?", t):
        return _bookmark(action="add")
    if re.fullmatch(rf"(?:add|put) {this} (?:to|in|into|on) {mine}", t):
        return _bookmark(action="add")
    if re.fullmatch(rf"(?:remove|delete|forget|unsave|unbookmark|take) {this} (?:from )?{mine}", t):
        return _bookmark(action="remove", current=True)
    if re.fullmatch(r"(?:unsave|unbookmark) (?:this|it)(?: page)?", t):
        return _bookmark(action="remove", current=True)
    # "my saved pages" is the list, not a page called "pages"
    named = (
        r"(?: page| site| link)?(?: for| called| named|:)? (?!(?:pages?|sites?|links?|list)$)(.+)"
    )
    m = re.fullmatch(rf"(?:remove|delete|forget|unsave|unbookmark) (?:the |my )?{_SAVED}{named}", t)
    if m:
        return _bookmark(action="remove", name=m.group(1).strip())
    m = re.fullmatch(
        rf"(?:open|go to|load|show|pull up|take me to) (?:my |the |a )?{_SAVED}{named}", t
    ) or re.fullmatch(rf"(?:open|go to|load|pull up|take me to) (.+?) (?:from|in|on) {mine}", t)
    # "play saved by the bell", "play my favorite things" are names; a saved page says so
    m = m or re.fullmatch(
        rf"play (?:my |the |a )?(?:bookmark(?:s|ed)?|{_SAVED} (?:page|site|link)){named}", t
    )
    if m:
        return _bookmark(action="open", name=m.group(1).strip())
    return None


def _plan_voice(t: str) -> IntentPlan | None:
    """Spoken-reply settings, so the phone's settings sheet and "stop talking" share one path."""
    noun = r"(?:the )?(?:voice|spoken|talking|audio) (?:replies|reply|responses|feedback)"
    m = re.fullmatch(rf"(?:(?:turn|switch|set) )?{noun} (on|off)", t) or re.fullmatch(
        rf"(?:turn|switch) (on|off) {noun}", t
    )
    if m:
        return _voice(enabled=m.group(1) == "on")
    if re.fullmatch(r"stop talking|stop replying|stop speaking|no more talking", t):
        return _voice(enabled=False)
    if re.fullmatch(r"start talking|talk to me|speak to me|start replying", t):
        return _voice(enabled=True)
    if re.fullmatch(r"(?:also )?(?:speak|talk|reply) (?:for|on) (?:the )?buttons?(?: taps?)?", t):
        return _voice(buttons=True)
    if re.fullmatch(r"(?:don't|do not|stop) (?:speak|talk|reply) (?:for|on) (?:the )?buttons?", t):
        return _voice(buttons=False)
    if re.fullmatch(r"(?:test|try|check)(?: out)?(?: the| your)? voice|say something", t):
        return _voice(test=True)
    styles = "|".join(sorted(_STYLE_NAMES, key=len, reverse=True))
    m = re.fullmatch(
        rf"(?:(?:set|change|use) )?(?:the )?(?:voice |reply )?style(?: to)? ({styles})", t
    )
    m = m or re.fullmatch(rf"(?:be|sound|talk|reply)(?: a bit)?(?: more)? ({styles})", t)
    if m:
        return _voice(style=_STYLE_NAMES[m.group(1)])
    names = "|".join(sorted(_VOICE_NAMES, key=len, reverse=True))
    m = re.fullmatch(rf"(?:use|switch to|change to|set|try)(?: the)? ({names}) voice", t)
    m = m or re.fullmatch(rf"(?:use|switch to|change to|set|try)(?: the)? ({names})", t)
    m = m or re.fullmatch(
        rf"(?:change|set|switch)(?: the| your)? voice(?: to)?(?: the)? ({names})", t
    )
    if m and (
        m.group(1) in ("sterling", "aurora", "jarvis", "friday", "chill", "aria")
        or " " in m.group(1)
        or "voice" in t
    ):
        return _voice(voice=_VOICE_NAMES[m.group(1)])
    return None


_DO_IT = re.compile(
    r"(?:play|make|turn|put|do|run) (?:it|this|that)(?: (?:a (?:bit|little)|much|even|way))?"
    r" (slower|faster|louder|quieter|softer|again|from the (?:start|beginning))"
)
_DO_IT_AS = {"softer": "quieter", "again": "start over", "from the start": "start over"}
_DO_IT_AS["from the beginning"] = "start over"


def _plan_timer_back(utterance: str) -> IntentPlan | None:
    """What a phone says to undo a cancelled timer: the time it had left, and the name it had.
    A line for each, when all of them were stopped."""
    steps: list[ActionStep] = []
    for line in utterance.strip().split("\n"):
        m = re.fullmatch(
            r"bring back the (?:(sleep|screen) )?(timer|alarm) with (\d{1,5}) seconds: (.{1,60})",
            line,
            re.IGNORECASE,
        )
        if m is None or not int(m[3]):
            return None
        action = {"sleep": "pause", "screen": "sleep_display"}.get((m[1] or "").lower(), "notify")
        args: dict[str, str | int | float | bool] = {
            "minutes": int(m[3]) / 60,
            "label": m[4],
            "action": action,
            "back": True,
        }
        if m[2].lower() == "alarm":
            args["alarm"] = True
        steps.append(ActionStep(op="timer_start", args=args))
    return _plan(Intent.TIMER, steps) if len(steps) <= 8 else None  # (no plan is longer)


_LEFT = r"(?:left|remaining|to go)"
_HOW_LONG = (
    r"(?:how (?:long|much (?:time|longer)|many minutes)(?: (?:is|are|does|do|has|have))?"
    r"(?: (?:there|i|we|you))?(?: have)?(?: got)?)"
)
_ITS_NAME = (
    r"(?:the |my |this |that )?(?!(?:the|my|i|we|you|has|have|is|are|does|do|there|got)\b)"
    r"([a-z0-9:]+(?: [a-z0-9]+){0,3}?)(?: timer| alarm)?"
)
_TIME_LEFT = re.compile(
    rf"{_HOW_LONG} {_LEFT}(?: (?:on|of|in|for) {_ITS_NAME})?"
    rf"|{_HOW_LONG} {_ITS_NAME}(?: have| got)? {_LEFT}"
    rf"|{_HOW_LONG} (?:on|for) (?:the |my )?([a-z]+(?: [a-z]+)?) (?:timer|alarm)"
    r"|when (?:does|will|is) (?:the|my) (?:next )?(?:([a-z0-9:]+(?: [a-z0-9]+){0,3}) )?"
    r"(?:timer|alarm)"
    r" (?:end|ring|go off|up|done|over|finish(?:ed)?)"
    r"|(?:what|which) (?:timers|alarms) are (?:running|on|set|there)|time left"
    r"|show(?: me)? (?:the|my) (?:timers|alarms)"
    r"|(?:when|what time) (?:is|are) (?:the|my) (?:next )?(?:timer|alarm)s?(?: set(?: for)?)?"
)
_A_FILM = re.compile(
    r"(?:movie|film|video|show|episode|song|track|tv|game|match|race|concert|programme?|clip)"
)
_WATCHED = (
    r"(?:(?:the |this |that )?(?:movie|film|video|show|episode|song|track|clip)|it|this|that)"
)
_FILM_LEFT = re.compile(  # "how much is left of the film", "when does it finish"
    rf"how much(?: more| longer)?(?: is| do (?:i|we) have)? {_LEFT}(?: (?:of|in|on) {_WATCHED})?"
    rf"|how much(?: more)? of {_WATCHED}(?: is)? {_LEFT}"
    rf"|(?:when|what time) (?:does|will|is) {_WATCHED}"
    r" (?:end|finish|stop|be (?:over|done|finished)|over|done|finished)"
)
_THANKS = re.compile(
    r"(?:(?:ok|okay|great|perfect|awesome|cool|nice|lovely|good)(?:,? )?)*"
    r"(?:thanks|thank you|thx|cheers|good job|well done|nice one)"
    r"(?: (?:a lot|so much|very much|mate|buddy|again|armrest|everyone))*"
)


_CLOCK_PLEASE = re.compile(
    r"(?:what(?:'s|s| is) the time|what time is it"
    r"|(?:tell|show) me the time|do you (?:know|have) the time)(?: (?:now|right now|is it))?"
)
_GOOD_NIGHT = re.compile(
    r"(?:ok(?:ay)? )?(?:good ?night|night night|nighty night|time for bed|bed ?time"
    r"|i(?:'m|m| am) (?:going|off) to (?:bed|sleep))(?: (?:everyone|all|armrest|tv))?"
)
_NO_PAUSE = "A timer can't be paused. Say \u201cadd 5 minutes\u201d to give it more time."
_WHO_IS_HERE = "Everyone who is connected is listed on the Remote page, at the bottom."
_HELLO = "Hello! Say what you'd like to watch, or \u201cwhat can you do?\u201d"
_ONE_TAB = "I close one tab at a time: say \u201cclose the tab\u201d, or pick them under Browse."


def _say(text: str) -> IntentPlan:
    return _plan(Intent.SYSTEM, [ActionStep(op="say", args={"text": text})])


def _plan_small_talk(t: str) -> IntentPlan | None:
    """ "How long is left on the rice timer?": this TV knows. "Thanks" is no title."""
    if _CLOCK_PLEASE.fullmatch(t):
        return _plan(Intent.TIMER, [ActionStep(op="time_left", args={"of": "clock"})])
    if _GOOD_NIGHT.fullmatch(t):
        return _ask("Good night! And the TV?", *_AT_NIGHT)
    if re.fullmatch(rf"(?:pause|hold|freeze|resume|unpause) (?!.*\b(?:and|then)\b){_RUNNING}s?", t):
        return _say(_NO_PAUSE)
    if re.fullmatch(
        r"(?:close|shut|exit) (?:all|every|all of)(?: the| my| of the| of my)?(?: open)? tabs?"
        r"|close everything",
        t,
    ):
        return _say(_ONE_TAB)
    if re.fullmatch(
        r"(?:hello|hi|hey|good (?:morning|afternoon|evening))(?: (?:there|armrest|tv))?", t
    ):
        return _say(_HELLO)
    if re.fullmatch(
        r"(?:who(?:'s| is| are)|which (?:phones|people|friends) are) (?:all )?"
        r"(?:connected|here|online)(?: (?:right )?now)?",
        t,
    ):
        return _say(_WHO_IS_HERE)
    if _THANKS.fullmatch(t):
        return _say("You're welcome.")
    if _FILM_LEFT.fullmatch(t):
        return _plan(Intent.TIMER, [ActionStep(op="time_left", args={"of": "film"})])
    m = _TIME_LEFT.fullmatch(t)
    if m is None:
        return None
    name = next((g for g in m.groups() if g), "")
    args: dict[str, str | int | float | bool] = {}
    if _A_FILM.fullmatch(name):
        args = {"of": "film"}
    elif name in ("sleep", "sleep timer"):
        args = {"kind": "sleep"}
    elif name not in ("", "it", "timer", "alarm", "timers", "alarms", "there", "time"):
        args.update(_this_one(name, t))
    elif re.search(r"\balarms?\b", t):
        args = {"kind": "alarm"}
    return _plan(Intent.TIMER, [ActionStep(op="time_left", args=args)])


def plan_text(utterance: str) -> IntentPlan | None:
    """Return a plan for a recognized command, else None (caller falls back to the LLM).

    A request made of several recognized commands ("open a new tab and play X on youtube music")
    becomes ONE plan whose steps run in order."""
    if (again := _plan_timer_back(utterance)) is not None:
        return again
    if (address := _plan_address(utterance)) is not None:
        return address
    if m := _DO_IT.fullmatch(normalize(utterance)):  # "play it slower" is no title
        return plan_text(_DO_IT_AS.get(m[1], m[1]))
    if _SEARCH_THEN_PICK.match(normalize(utterance)):
        return (
            None  # "search X and play a song with Y": needs a look at the results, so ask the LLM
        )
    single = _plan_single(utterance)
    if single is not None and single.steps[0].op == "click_text":
        return _plan_compound(utterance) or single  # "press enter and go back" is two things
    return (
        single
        or _plan_small_talk(normalize(utterance))
        or _plan_question(normalize(utterance))
        or _plan_web_question(utterance)
        or _plan_compound(utterance)
    )


# Points at the page, or is no name of anything: only a look at the screen could tell what it is.
_NOT_A_NAME = re.compile(
    r"(?:it|this|that|these|those|one|something|anything|another|more)"
    r"(?: (?:one|video|song|episode|result|movie|show|page|else|again|now|here|next)s?)?"
    r"|(?:it|this|that) on .*"
    r"|(?:number|episode|season|result)(?: .*)?"
    r"|(?:the |my )?(?:first|second|third|last|next|previous|other|same)"
    r"(?: (?:one|video|song|episode|result|movie|show))?"
    r"|the (?:one|pilot|video|song|movie|show|tv|screen)(?: .*)?"
    r"|(?:an? )?(?:video|song|movie|film|show|game|playlist|episode)s?"
    r"|.* (?:and|then) (?:then )?(?:full ?screen|volume|mute|pause|turn|open|set|close|go|skip|"
    r"play|search|make|put)\b.*"
)


# What a typing thumb gets wrong most: an AI reads over it, and this is for when there is none.
_KNOWN_WORDS = (
    "play", "pause", "resume", "netflix", "youtube", "spotify", "twitch", "volume", "mute",
    "unmute", "subtitles", "fullscreen", "next", "previous", "timer", "minutes", "louder",
    "quieter", "open", "search", "forward", "rewind", "skip", "cancel",
)  # fmt: skip


def _slipped(typed: str, meant: str) -> bool:
    """One letter left out, put in twice or swapped with its neighbour. Not one letter for another:
    "plan" is a word of its own, not "play" gone wrong."""
    if typed == meant or typed[0] != meant[0]:
        return False
    if len(typed) == len(meant):
        i = next(n for n, (a, b) in enumerate(zip(typed, meant, strict=True)) if a != b)
        return typed[i : i + 2] == meant[i : i + 2][::-1] and typed[i + 2 :] == meant[i + 2 :]
    short, long = sorted((typed, meant), key=len)
    return len(long) - len(short) == 1 and any(
        long[:i] + long[i + 1 :] == short for i in range(len(long))
    )


_SITE_WORDS = ("netflix", "youtube", "spotify", "twitch")
# After these comes the name of something, which is left as it was typed.
_NAMING_VERBS = {"play", "watch", "listen", "put", "search", "find", "look", "open"}
_REAL_WORDS = {"time", "times", "minute", "subtitle"}


def _respell(word: str, known_words: tuple[str, ...]) -> str:
    if len(word) <= 3 or word in _REAL_WORDS:
        return word
    for known in known_words:
        if _slipped(word, known) and word not in (f"{known}s", f"{known}d"):
            return known
    return word


def _spelled(utterance: str) -> str:
    words = normalize(utterance).split()
    if not words:
        return ""
    first = _respell(words[0], _KNOWN_WORDS)
    if first not in _NAMING_VERBS:
        return " ".join(_respell(word, _KNOWN_WORDS) for word in words)
    rest = [
        _respell(word, _SITE_WORDS) if before in ("on", "from", first) else word
        for before, word in zip([first, *words[1:]], words[1:], strict=False)
    ]
    return " ".join([first, *rest])


def respelled(utterance: str) -> IntentPlan | None:
    """ "puase": the plain command it was meant to be. None when nothing was misspelled."""
    spelled = _spelled(utterance)
    return plan_text(spelled) if spelled != normalize(utterance) else None


# Things of the player, the room and the PC. After "put ... on" or "show me" they are meant, and
# never a video of that name.
_CONTROL = re.compile(
    r"(?:the |my |a |some )?(?:(?:[a-z]+ )?(?:subtitles?|closed captions?|captions?|cc)"
    r"(?: in [a-z]+)?|sound|audio|volume|mute|full ?screen|lights?|lamps?|timers?|alarms?|"
    r"microphone|mic)(?: back)?"
)
_ON_THE_PC = re.compile(
    r"(?:the |my |all the |all my )?(?:bookmarks?|favou?rites?|saved pages?|tabs?|menu|time|clock|"
    r"settings|history|controls?|buttons?|desktop|keyboard|touchpad|phones?|page)"
)


def plan_without_ai(utterance: str) -> IntentPlan | None:
    """ "play lofi", when no AI answers (or there is none): what YouTube finds. With one, plan_text
    leaves these to it, because the thing meant may be on the page already. Slips of the thumb
    are put right here too."""
    if (plan := respelled(utterance)) is not None:
        return plan
    spelled = _spelled(utterance)
    places = "|".join(re.escape(n) for n in sorted({**_OPEN_URLS, **_SITE_URLS}, key=len))
    m = re.fullmatch(  # "go to netflix and play dune", "put dune on"
        rf"(?:open|go to|launch) (?P<s>{places}) (?:and then|then|and)"
        r" (?:play|watch|put on|search(?: for)?|find|look for) (?P<q>.+)",
        spelled,
    )
    if m:
        wish = f"play {m['q']} on {m['s']}"
        return plan_text(wish) or plan_without_ai(wish)
    m = re.fullmatch(r"put (?!on )(.{2,100}) on", spelled) or re.fullmatch(
        r"put on (.{2,100})", spelled
    )
    if m and _CONTROL.fullmatch(m.group(1)):  # "put the subtitles on": no title to look for
        return plan_text(f"turn {m.group(1)} on") or plan_text(m.group(1))
    if m and not spelled.startswith("put on "):
        return plan_without_ai(f"play {m.group(1)}")
    m = re.fullmatch(r"(?:show|find) me (?:some |a )?(.{2,100})", spelled)
    if m:
        thing = m.group(1)
        if (name := thing.removeprefix("the ")) in _OPEN_URLS or name in _SITE_URLS:
            return _plan_site(f"open {name}")
        if _CONTROL.fullmatch(thing) or _ON_THE_PC.fullmatch(thing):
            return plan_text(f"show {thing}")
        if not _NOT_A_NAME.fullmatch(thing):  # which one is for them to say
            return _plan_page_actions(f"search youtube for {thing}")
    m = re.fullmatch(
        r"(?:play|put on|listen to|watch)(?: me)?(?: some)? (.{2,100}?)(?: for (?:me|us))?"
        r"(?: on (?:the )?(?:tv|screen))?( in a new tab)?",
        spelled,
    )
    if m is None:  # "timer 10 minutes for pasta and play dune": both
        both = re.fullmatch(
            r"(.+?) (?:and then|then|and) ((?:play|put on|listen to|watch) .+)", spelled
        )
        first = plan_text(both[1]) if both else None
        rest = plan_without_ai(both[2]) if both and first else None
        if first is None or rest is None or "ask" in (first.steps[0].op, rest.steps[0].op):
            return None
        return merge_plans([first, rest])
    if _NOT_A_NAME.fullmatch(m.group(1)):  # "play dune on netflix and volume 30": both
        both = re.fullmatch(r"(.+?) (?:and then|then|and) (.+)", spelled)
        rest = plan_text(both.group(2)) if both else None
        first = plan_without_ai(both.group(1)) if both and rest else None
        if first is None or rest is None or rest.steps[0].op == "ask":
            return None
        return merge_plans([first, rest])
    tab = m.group(2) or ""
    if (service := m.group(1).removeprefix("the ")) in _OPEN_URLS or service in _SITE_URLS:
        return _plan_site(
            f"open {service}{tab}"
        )  # "watch netflix": the place, not a video about it
    elsewhere = "|".join(re.escape(n) for n in sorted(_OPEN_URLS, key=len, reverse=True))
    there = re.fullmatch(rf"(.+) (?:on|from|in|with) ({elsewhere})", m.group(1))
    if there:  # YouTube is not what was asked for: that site's own search
        if _NOT_A_NAME.fullmatch(there.group(1)):  # "something on netflix": choose there
            return _plan_site(f"open {there.group(2)}{tab}")
        return _plan_page_actions(f"search {there.group(1)} on {there.group(2)}{tab}")
    return _plan_site(f"play {m.group(1)} on youtube{tab}")


_SEARCH_THEN_PICK = re.compile(
    r"^(?:search|look up|find|google)\b.+?\b(?:and|then|and then)\s+(?:play|open|click|pick|choose|"
    r"select|watch|put on|start)\b.+\b(?:with|by|featuring|feat|from|where|that|which|any|the "
    r"(?:best|newest|latest|first|top|most))\b"
)


# Questions about the world, not the screen: Edge/Bing (with Copilot's summary) answers them.
_WEB_QUESTION = re.compile(
    r"^(?:what(?:'s| is| are| was| were)|who(?:'s| is| was| are| won| wins| invented| made| wrote)|"
    r"when (?:is|was|did|does)|"
    r"where (?:is|are|was)|why (?:is|are|do|does|did)|"
    r"how (?:do|does|did|many|much|old|tall|far|long)"
    r"(?: i| you| to)?|how's|how is|can you tell me|tell me|do you know)\b.+"
)
_WORLD_TOPIC = re.compile(
    r"\b(?:weather|forecast|temperature|news|score|scores|stock price|exchange rate)\b"
)
# "play the news", "close the news tab": a command about something of that name.
_COMMAND_FIRST = re.compile(
    r"^(?:play|watch|listen|put|start|pause|stop|resume|continue|close|turn|switch|skip|next|save|"
    r"click|press|select|choose|pick|mute|unmute|set|cancel|remove|delete|add|type|make|move|rewind|"
    r"restart|replay|record)\b"
)
# "what is playing", "what episode is this", "who sings this": about the screen, the LLM answers.
_ABOUT_THE_SCREEN = re.compile(
    r"\b(?:this|that|these|those|it|its|playing|on (?:the )?screen|here|current|now playing|"
    r"i (?:just )?(?:said|asked|played)|you (?:just )?(?:did|said|played|opened)|"
    r"(?:left|remaining)$)\b"
)
# "what's the volume", "how do i pair a friend": about the remote itself, no search helps.
_ABOUT_THE_REMOTE = re.compile(
    r"\b(?:the (?:volume|(?:sleep )?timer|(?:pairing |qr )?code|qr)\b(?! (?:of|for) )"
    r"|my (?:timers?|bookmarks|saved pages)|pair (?:a|my|another)|armrest)\b"
)


def _plan_web_question(utterance: str) -> IntentPlan | None:
    t = normalize(utterance)
    if len(t.split()) < 3 or _ABOUT_THE_SCREEN.search(t) or _ABOUT_THE_REMOTE.search(t):
        return None
    if not _WEB_QUESTION.match(t):
        if not _WORLD_TOPIC.search(t) or _COMMAND_FIRST.match(t):
            return None
        t = re.sub(r"^(?:open|go to|show(?: me)?|pull up|bring up|take me to|check) ", "", t)
    query = re.sub(r"^(?:can you )?(?:tell me|do you know)\s+", "", t).strip(" ?.!")
    return _plan(
        Intent.NAVIGATE,
        [ActionStep(op="web_search", args={"query": query, "aside": True})],  # not over a film
        {"query": query},
    )


_JOINERS = re.compile(r"\s*(?:,\s*(?:and\s+)?(?:then\s+)?|\band then\b|\bthen\b|\band\b)\s*")
MAX_PARTS = 4


def _plan_piece(piece: str, utterance: str) -> IntentPlan | None:
    if _length(_digits(piece)):
        return None
    typed = re.search(re.escape(piece), utterance, re.IGNORECASE)  # an address keeps its capitals
    return _plan_address(typed[0] if typed else piece) or _plan_single(piece)


def _plan_compound(utterance: str) -> IntentPlan | None:
    """Split on "and" / "then" / commas where EVERY piece is a command we understand.

    Splitting only when all pieces parse keeps "search tom and jerry" in one piece, and the
    attempt that yields the most pieces wins ("mute, new tab and fullscreen")."""
    t = normalize(utterance)
    cuts = [m.span() for m in _JOINERS.finditer(t)]
    if not cuts or len(cuts) > MAX_PARTS * 2:
        return None
    best: list[IntentPlan] = []
    for mask in range(1, 2 ** len(cuts)):  # every way of choosing which joiners really split
        chosen = [cuts[i] for i in range(len(cuts)) if mask >> i & 1]
        if len(chosen) + 1 > MAX_PARTS or len(chosen) + 1 <= len(best):
            continue
        bounds = [0, *[x for span in chosen for x in span], len(t)]
        pieces = [t[bounds[i] : bounds[i + 1]].strip() for i in range(0, len(bounds), 2)]
        # a length alone is the rest of the piece before it, never a timer of its own
        plans = [_plan_piece(p, utterance) if p else None for p in pieces]
        if all(p is not None for p in plans):
            best = [p for p in plans if p is not None]
    if len(best) < 2:
        return None
    asks = [p for p in best if p.steps[0].op == "ask"]
    return asks[0] if asks else merge_plans(best)  # an open question comes before the rest


def merge_plans(plans: list[IntentPlan]) -> IntentPlan | None:
    """One plan out of several, steps in order. The last part decides the overall intent."""
    steps: list[ActionStep] = []
    slots: dict[str, str | int | float] = {}
    for plan in plans:
        for step in plan.steps:
            if not (steps and steps[-1] == step and step.op == "browser_nav"):  # no double tabs
                steps.append(step)
        slots.update(plan.slots)
    if len(steps) > 8:
        return None
    slots["parts"] = len(plans)
    return IntentPlan(
        intent=plans[-1].intent, confidence=1.0, slots=slots, steps=steps, source="fastpath"
    )


_KEY_NAMES = {
    "escape": "esc", "esc": "esc", "enter": "enter", "return": "enter", "tab": "tab",
    "space": "space", "spacebar": "space", "space bar": "space", "backspace": "backspace",
    "delete": "delete", "home": "home", "end": "end", "page up": "pageup", "page down": "pagedown",
    "left": "left", "right": "right", "up": "up", "down": "down",
    "left arrow": "left", "right arrow": "right", "up arrow": "up", "down arrow": "down",
}  # fmt: skip
_MOD_NAMES = {"control": "ctrl", "ctrl": "ctrl", "alt": "alt", "shift": "shift"}
_KEY_WORD = "|".join(sorted((re.escape(k) for k in _KEY_NAMES), key=len, reverse=True))
_MOD_WORD = "|".join(_MOD_NAMES)
_ONE_KEY = rf"(?:f ?(?:1[0-2]|[1-9])|{_KEY_WORD}|[a-z0-9])"
_PRESS = re.compile(
    rf"(?:press|hit|tap|push|send)(?: the)?"
    rf"((?: (?:{_MOD_WORD})(?: key)?(?: and| plus|\+)?)*) ?({_ONE_KEY})(?: key| button)?"
)


def _plan_keypress(t: str) -> IntentPlan | None:
    """ "press F11", "hit escape", "press control L", "press alt left": a key chord, as said."""
    m = _PRESS.fullmatch(t)
    if m is None:
        return None
    mods = [_MOD_NAMES[w] for w in re.findall(_MOD_WORD, m.group(1))]
    name = m.group(2).replace("f ", "f")  # "f 11" is how it hears "F11"
    key = _KEY_NAMES.get(name, name)
    args: dict[str, str | int | float | bool] = {"key": key}
    if mods:
        args["mods"] = "+".join(dict.fromkeys(mods))
    return _plan(Intent.SYSTEM, [ActionStep(op="press_key", args=args)])


_SPEED_WORDS = {"half": 0.5, "normal": 1.0, "regular": 1.0, "double": 2.0}
_RATE = r"(\d(?:\.\d{1,2})?|\.\d{1,2}|\d point \d{1,2})"
_TIMES = r"(?: ?x| times| ?×)?"
_SPEED_NOUN = r"(?:(?:playback|play|video|player) )?speed"


def _speed(**args: float) -> IntentPlan:
    return _plan(Intent.MEDIA_CONTROL, [ActionStep(op="speed", args=dict(args))])


def _plan_speed(t: str) -> IntentPlan | None:
    """ "change the speed of the player to 1.25 times speed", "play at 2x", "normal speed"."""
    of = r"(?: of)?(?: the)?(?: video| player| playback)?"
    m = (
        re.fullmatch(
            rf"(?:(?:set|change|put|make|turn)(?: the)? )?{_SPEED_NOUN}{of}"
            rf"(?: to| at)? {_RATE}{_TIMES}(?: speed)?",
            t,
        )
        or re.fullmatch(
            r"(?:play|watch|go|run|set it|put it)(?: it| this| the video)?"
            rf" (?:at|on) {_RATE}{_TIMES}(?: speed)?",
            t,
        )
        or re.fullmatch(rf"{_RATE}{_TIMES} speed|speed {_RATE}{_TIMES}", t)
    )
    if m:
        rate = float(next(g for g in m.groups() if g).replace(" point ", "."))
        return _speed(rate=rate) if 0.25 <= rate <= 4 else None
    words = "|".join(_SPEED_WORDS)
    m = re.fullmatch(
        r"(?:(?:set|change|put|go back to|back to|reset to|play at|play it at|use)(?: it)?"
        rf"(?: to)?(?: the)? )?({words}) {_SPEED_NOUN}",
        t,
    )
    if m:
        return _speed(rate=_SPEED_WORDS[m.group(1)])
    if re.fullmatch(rf"reset(?: the)? {_SPEED_NOUN}", t):
        return _speed(rate=1.0)
    up = rf"speed (?:it |this |the video )?up|play faster|faster|increase(?: the)? {_SPEED_NOUN}"
    if re.fullmatch(up, t):
        return _speed(delta=0.25)
    down = rf"slow (?:it |this |the video )?down|play slower|slower|decrease(?: the)? {_SPEED_NOUN}"
    if re.fullmatch(down, t):
        return _speed(delta=-0.25)
    return None


_SET_UP = r"(?:(?:set|start|add|make|create|give)(?: me)? )"
_SCREEN = r"(?:the )?(?:tv|telly|television|screen|display)"
_CALLED = (  # "... for pizza", "... called pasta"; "for me" names nothing
    rf"(?:(?:the|my|a|an|some) )?(?!(?:{_OFF}|the|new|another|sleep|me|us|now|it|this|that)\b)"
    r"(?!.*\b(?:and|then|timer)\b)([a-z]+(?: [a-z]+){0,3})"
)
# After "and" these begin another command; "timer 10 minutes" after them is no timer's name
_VERBS = (
    r"(?:play|watch|put|find|search|show|open|turn|set|start|go|make|pause|stop"
    r"|skip|mute|unmute|close|switch|listen|look|resume|add|cancel|remove|remind|tell|wake"
    r"|give|clear|delete|scroll|take|bring|read|say|type)"
)
_AND_ALL = (  # "... called fish and chips"
    rf"(?:(?:the|my|a|an|some) )?(?!(?:{_OFF}|the|new|another|sleep|me|us|now|it|this|that)\b)"
    rf"(?!.*\b(?:then|timer)\b)([a-z]+(?: [a-z]+){{0,2}} and (?!{_VERBS}\b)([a-z]+(?: [a-z]+)?))"
)
_ABOUT = r"(?:to|(?:about|of)(?: (?:the|my|our|your|an?|some))?)"
_THING = r"(?!.*\btimer\b)(.{2,60}?)"  # what to be reminded of, in any words
_TIME = rf"({_CLOCK}|\d{{1,2}})"  # after "at": a number alone will do


def _plan_alarm(t: str) -> IntentPlan | None:
    """ "set an alarm for 7 pm", "remind me at 18:30 to call mom", "turn off the tv at 11 pm"."""
    named = rf"(?: (?:for|called|named) {_CALLED})?"
    m = re.fullmatch(
        r"(?:(?:set|change|move|switch) (?:the|my) (?:(?!(?:new|next)\b)(?P<a>[a-z0-9:]+"
        r"(?: [a-z0-9]+){0,3}?) )?alarm to"
        r"|make (?:the|my) (?:(?!(?:new|next)\b)(?P<b>[a-z0-9:]+(?: [a-z0-9]+){0,3}?) )?alarm"
        rf"(?: to)?) (?P<at>{_CLOCK}|\d{{1,2}})",
        t,
    )
    if m:  # "make the alarm 8 am", "change the 7 am alarm to 8 am"
        which = m["a"] or m["b"] or ""
        must = bool(which) or not t.startswith(("set", "make"))
        return _changed(_alarm(m["at"], "notify"), which, must)
    m = re.fullmatch(
        rf"{_SET_UP}?(?:a |an |my |the )?(?:new |another )?alarm (?:(?:at|for|by) )?{_TIME}{named}",
        t,
    ) or re.fullmatch(
        rf"{_SET_UP}?(?:a |an )?(?:new |another )?timer (?:for|until|till|to) ({_CLOCK}){named}",
        t,
    )
    if m:
        return _alarm(m[1], "notify", m[2] or "")
    m = re.fullmatch(
        rf"(?:remind|wake|tell) (?:me|us)(?: up)? (?:at|for|by) {_TIME}(?: {_ABOUT} {_THING})?", t
    )
    if m:
        return _alarm(m[1], "notify", m[2] or "")
    m = re.fullmatch(rf"remind (?:me|us) {_ABOUT} {_THING} at {_TIME}", t)
    if m:
        return _alarm(m[2], "notify", m[1])
    m = re.fullmatch(rf"(?:pause|stop)(?: playing)?{_MEDIA_NOUN} at {_TIME}", t)
    if m:
        return _alarm(m[1], "pause")
    m = re.fullmatch(rf"(?:turn|switch)(?: off(?: {_SCREEN})?| {_SCREEN} off) at {_TIME}", t)
    return _alarm(m[1], "sleep_display") if m else None


def _plan_single(utterance: str) -> IntentPlan | None:
    t = normalize(utterance)

    page = (
        _plan_voice(t)
        or _plan_speed(t)
        or _plan_keypress(t)
        or _plan_bookmarks(t)
        or _plan_browser_prefs(t)
        or _plan_subtitles(t)
        or _plan_browser(t)
        or _plan_site(t)
        or _plan_page_actions(t)
        or _plan_click_text(t)
    )
    if page is not None:  # "play it on youtube": only a look at the screen could tell what
        thing = page.slots.get("query") if page.steps[0].op == "navigate" else None
        return None if thing in ("it", "this", "that") else page

    if re.fullmatch(rf"(?:pause|stop|hold on|hold up)(?: playing)?{_MEDIA_NOUN}", t):
        return _media("pause", "paused")
    if re.fullmatch(rf"(?:resume|continue|unpause|play|start){_MEDIA_NOUN}", t):
        return _media("play", "video_playing")
    move = r"(?:skip|go|jump|move)(?: on)?(?: forward| back)? to (?:the )?"
    if re.fullmatch(
        rf"(?:next|skip|skip to next|play (?:the )?next){_MEDIA_NOUN}"
        rf"|{move}next(?: one)?{_MEDIA_NOUN}|next one",
        t,
    ):
        return _media("next")
    if re.fullmatch(
        rf"(?:previous|prev|last|play (?:the )?previous){_MEDIA_NOUN}"
        rf"|{move}(?:previous|last)(?: one)?{_MEDIA_NOUN}|previous one",
        t,
    ):
        return _media("prev")

    m = re.fullmatch(
        rf"(?:set |turn |change )?(?:the )?volume (?:(?:to|at) )?{_NUM}(?: percent|%)?", t
    )
    m = m or re.fullmatch(rf"(?:set |make it |turn it to ){_NUM}(?: percent|%)? ?volume", t)
    m = m or re.fullmatch(
        r"(?:turn|raise|lower|increase|decrease|reduce|bring) (?:(?:up|down) )?"
        rf"(?:it|(?:the )?(?:volume|sound))(?: (?:up|down))? to {_NUM}(?: percent|%)?",
        t,
    )
    if m:
        level = int(m.group(1))
        if level > 100:  # "volume 400": 40 misheard, more often than a wish for full blast
            return _ask("The volume goes from 0 to 100. How loud?", *_FULL_BLAST)
        return _plan(
            Intent.VOLUME,
            [ActionStep(op="volume_set", args={"level": level}, expect="volume_set")],
            {"level": level},
        )
    if re.fullmatch(
        r"(?:(?:set|turn|put) )?(?:the )?volume (?:to |at )?(?:the )?(?:max(?:imum)?|full)"
        r"|(?:(?:put|turn|set)(?: it)? (?:on |to |up to )?)?(?:max(?:imum)?|full) volume"
        r"|turn (?:it|the volume) (?:all the way up|up all the way)",
        t,
    ):
        return _plan(
            Intent.VOLUME,
            [ActionStep(op="volume_set", args={"level": 100}, expect="volume_set")],
            {"level": 100},
        )
    sound = r"(?:it|(?:the )?(?:volume|sound))"
    for key, words, way in (
        ("vol_up", rf"louder|(?:raise|increase|turn up) {sound}|turn up the tv", "up"),
        (
            "vol_down",
            rf"quieter|(?:lower|decrease|reduce|turn down) {sound}|turn down the tv",
            "down",
        ),
    ):
        m = re.fullmatch(
            rf"(?:make it )?(?:(a bit|a little(?: bit)?|slightly|a lot|much) )?"
            rf"(?:{words}|volume {way}"
            rf"|turn (?:(?:it|that|volume|the volume|the sound|the tv) )?{way})"
            r"(?: (?:by )?(a (?:little )?bit|a little|a touch|a notch|slightly|a lot))?",
            t,
        )
        if m:
            much = m.group(1) or m.group(2) or ""
            return _volume_key(key, 10 if much in ("a lot", "much") else 2 if much else 5)
    m = re.fullmatch(  # "volume up 10"
        rf"(?:volume|turn (?:it|(?:the )?volume)) (up|down) (?:by )?{_NUM}(?: percent|%)?", t
    )
    if m:  # a press of the key is two points
        return _volume_key(f"vol_{m.group(1)}", max(1, min(25, (int(m.group(2)) + 1) // 2)))
    if re.fullmatch(
        r"(?:mute|silence|be quiet)(?: the)?(?: tv| sound| audio| volume| it)?"
        r"|(?:turn )?(?:the )?sound off|turn off the sound",
        t,
    ):
        return _mute("on")
    if re.fullmatch(
        r"(?:unmute|turn the sound back on)(?: the)?(?: tv| sound| audio| volume| it)?"
        r"|(?:turn )?(?:the )?sound (?:back )?on",
        t,
    ):
        return _mute("off")

    if re.fullmatch(
        r"(?:(?:make it |go |turn on |enter )?full ?screen|maximize(?: the video)?)", t
    ):
        return _plan(Intent.FULLSCREEN, [ActionStep(op="fullscreen", expect="is_fullscreen")])
    if re.fullmatch(
        r"(?:exit|leave|get out of|close|stop|turn off|undo|cancel)(?: the)? full ?screen(?: mode)?"
        r"|(?:un-?|no |not )full ?screen|(?:minimi[sz]e|shrink)(?: the)?(?: video| player)?",
        t,
    ):
        return _browser("exit_fullscreen")
    if re.fullmatch(rf"(?:(?:play|watch|start) (?:the )?|{move}|the )?next episode", t):
        return _plan(Intent.NAVIGATE, [ActionStep(op="click_text", args={"text": "Next Episode"})])
    m = re.fullmatch(r"skip(?: the| this)? (intro|recap|credits|opening)", t)
    if m:  # the streaming sites' own buttons: "Skip Intro", "Skip Recap", "Skip Credits"
        label = f"Skip {m.group(1).capitalize()}"
        return _plan(Intent.NAVIGATE, [ActionStep(op="click_text", args={"text": label})])
    if re.fullmatch(
        r"(?:restart|start over|start again|replay)(?: the| this)?(?: video| episode| song| movie"
        r"| film| show| track)?(?: from the (?:beginning|start))?"
        r"|start (?:the |this )?(?:video|episode|song|movie|film|show|track) (?:again|over)"
        r"|(?:play|go back to|start) from the (?:beginning|start)",
        t,
    ):
        return _seek(-100_000)  # clamped to the start
    if re.fullmatch(r"(?:skip|skip this ad|skip the ad|close|get rid of)(?: the| this)? ads?", t):
        return _plan(Intent.MEDIA_CONTROL, [ActionStep(op="close_ad", expect="no_ad")])
    if re.fullmatch(r"close(?: this| the)? tab", t):
        return _plan(Intent.TAB, [ActionStep(op="close_tab")])

    span = (
        rf"(?: (?:by )?(?:{_NUM}|(a|an|one)) ?(seconds?|secs?|minutes?|mins?)"
        r"| a (?:little )?bit| a little)?"
    )
    m = re.fullmatch(
        rf"(?:skip ahead|skip forward|seek forward|forward|fast forward|jump ahead|go forward)"
        rf"{span}",
        t,
    )
    if m:
        return _seek(_seconds(m, default=10))
    m = re.fullmatch(rf"(?:skip back(?:ward)?|seek back(?:ward)?|rewind|back|jump back){span}", t)
    if m:
        return _seek(-_seconds(m, default=10))
    m = re.fullmatch(rf"go back{span}", t)  # plain "go back" is the browser's back button
    if m and t != "go back":
        return _seek(-_seconds(m, default=10))

    m = re.fullmatch(  # "skip 30 seconds", "jump 2 minutes back"
        rf"(?:skip|jump|seek) (?:{_NUM}|(a|an|one)) ?(seconds?|secs?|minutes?|mins?)"
        r"(?: (?:ahead|forwards?|(back(?:wards?)?)))?",
        t,
    )
    if m:
        return _seek(_seconds(m, default=10) * (-1 if m.group(4) else 1))

    m = re.fullmatch(r"(?:skip|jump)(?: (?:ahead|forwards?|(back(?:wards?)?)))? (\d{2,3})", t)
    if m:  # "skip 30": seconds
        return _seek(int(m.group(2)) * (-1 if m.group(1) else 1))

    m = re.fullmatch(  # "jump to 10:00", "go to 1 hour 20 minutes", "the 10 minute mark"
        r"(?:(?:skip|jump|seek|go|move|fast forward|rewind)"
        r"(?: (?:ahead|forwards?|back(?:wards?)?))? to"
        r"|(?:play|start|continue|resume)(?: it| this)? from) (?:the )?"
        rf"(?:(?:(\d{{1,2}}):)?(\d{{1,3}}):(\d{{2}})|minute {_NUM}|({_LENGTH})(?: in| mark)?)",
        t,
    )
    if m:
        if m.group(3):
            hours, minutes, seconds = (int(m.group(i) or 0) for i in (1, 2, 3))
            return _seek_to(hours * 3600 + minutes * 60 + seconds)
        long = _length(m.group(4) or m.group(5))
        return _seek_to(round(long[0] * 60)) if long else None

    m = re.fullmatch(
        r"(?:make (?:the|my) (?P<a>sleep )?timer (?:to |last )?|set (?:the|my) "
        rf"(?:(?P<b>sleep )timer (?:for|to)|timer to) )(?P<n>{_LENGTH}|\d{{1,3}})",
        t,
    )
    if m:  # "make the timer 20 minutes": the one that runs, or a new one
        return _changed(_timer(m["n"], "pause" if m["a"] or m["b"] else "notify"))
    m = re.fullmatch(
        r"set (?:the|my) (?!(?:new|another|sleep)\b)(?!.*\b(?:and|then)\b)"
        rf"([a-z]+(?: [a-z]+){{0,3}}) timer (?:for|to) ({_LENGTH})",
        t,
    )
    if m:  # "set the pasta timer to 20 minutes": the same
        return _changed(_timer(m[2], "notify", m[1]), m[1])
    m = re.fullmatch(
        rf"{_SET_UP}?(?:a |an |my |the )?(?:new |another )?(sleep )?timer"
        rf" (?:for |of |to |in )?({_LENGTH}|\d{{1,3}})",
        t,
    )
    if m:
        return _timer(m.group(2), "pause" if m.group(1) else "notify")
    m = re.fullmatch(rf"{_SET_UP}(?:a |an |my |the )?alarm (?:for|in|to go off in) ({_LENGTH})", t)
    if m:
        return _timer(m.group(1), "notify", alarm=True)
    m = re.fullmatch(  # "set a 10 minute timer", "half an hour sleep timer"
        rf"{_SET_UP}?(?:a |an )?({_LENGTH})"
        r" (?:(?!(?:and|to|the|my|for|of|on|more) )([a-z]+(?: [a-z]+)?) )?timer",
        t,
    )
    if m:
        name = m.group(2) or ""
        return _timer(m.group(1), *(("pause",) if name == "sleep" else ("notify", name)))
    if (longer_by := _more_time(t)) is not None:  # of the one that runs
        return _plan(Intent.TIMER, [ActionStep(op="timer_add", args={"minutes": longer_by})])
    if _SNOOZE.fullmatch(t):  # (while one rings, plan_moment came first)
        return _seen("", SNOOZE_MIN)
    running = _RUNNING
    m = re.fullmatch(rf"(?:make|change|set) it (?:to |for )?(?P<n>{_LENGTH})", t) or re.fullmatch(
        rf"(?:make|change|switch) {running} (?:to |last |for )?(?P<n>{_LENGTH})", t
    )
    if m and (long := _length(m["n"])):  # "make it 20 minutes"
        name = (m[1] or "") if m.re.groups > 1 else ""
        args: dict[str, str | int | float | bool] = {"minutes": long[0], "total": True}
        if name.endswith(" sleep"):  # "the 45 minutes sleep timer", or one called "Go to sleep"
            args.update({"kind": "sleep", "named": name})
        else:
            args.update(_this_one(name, t))
        return _plan(Intent.TIMER, [ActionStep(op="timer_add", args=args)])
    more = r"(?:another |an extra )?"
    longer = re.sub(rf"\bmore (?={_UNIT}\b)", "", t)  # "5 more minutes"
    m = re.fullmatch(
        rf"(?:add|put|give(?: me)?) {more}(?P<n>{_LENGTH})(?: more)? (?:to|on) {running}", longer
    )
    m = m or re.fullmatch(
        rf"(?:extend|lengthen) {running} (?:by|for) {more}(?P<n>{_LENGTH})", longer
    )
    m = m or re.fullmatch(rf"give {running} {more}(?P<n>{_LENGTH})(?: more)?", longer)
    if m and (long := _length(m["n"])):
        name = next((g for g in m.groups() if g and g != m["n"]), "")
        args = {"minutes": long[0], **_this_one(name, t)}  # "the 45 minutes sleep timer"
        return _plan(Intent.TIMER, [ActionStep(op="timer_add", args={**args})])
    m = re.fullmatch(rf"(?:add|put) ({_LENGTH})(?: more)? (?:to|on) {_CALLED}", longer)
    if m and (long := _length(m[1])):  # "add 2 minutes to tea"
        args = {"minutes": long[0], "label": m[2]}
        return _plan(Intent.TIMER, [ActionStep(op="timer_add", args={**args})])
    m = re.fullmatch(
        rf"(?:(?:pause|stop)(?: playing)?{_MEDIA_NOUN}|(?:go to )?sleep) in ({_LENGTH})", t
    )
    if m:
        return _timer(m.group(1), "pause")
    m = re.fullmatch(rf"(?:turn|switch)(?: off(?: {_SCREEN})?| {_SCREEN} off) in ({_LENGTH})", t)
    if m:
        return _timer(m.group(1), "sleep_display")
    m = re.fullmatch(
        rf"{_SET_UP}?(?:a |an |my )?(?!(?:{_OFF}|the|new|another)\b)([a-z]+(?: [a-z]+)?) timer"
        rf" (?:for |of )({_LENGTH})",
        t,
    ) or re.fullmatch(  # "pasta timer 12 minutes"
        rf"{_SET_UP}?(?:a |an |my )?(?!(?:{_OFF}|{_VERBS}|the|new|another|extend|lengthen|shorten"
        r"|reduce|change|restart|reset|when|how|what|is)\b)"
        rf"([a-z]+(?: [a-z]+)?) timer ({_LENGTH})",
        t,
    )
    if m:  # "set a pasta timer for 12 minutes"
        return _timer(m.group(2), "notify", m.group(1))
    name_it = r"(?:for|called|named|labell?ed)"
    m = re.fullmatch(  # "set a timer for 10 minutes called pasta", "timer 5 minutes for pizza"
        rf"{_SET_UP}?(?:a |an |my |the )?(?:new |another )?timer (?:for |of )?({_LENGTH})"
        rf" {name_it} {_CALLED}",
        t,
    ) or re.fullmatch(rf"{_SET_UP}?(?:a |an )?({_LENGTH}) timer {name_it} {_CALLED}", t)
    if m:
        return _timer(m.group(1), "notify", m.group(2))
    m = re.fullmatch(
        rf"{_SET_UP}?(?:a |an |my |the )?(?:new |another )?timer (?:for |of )?({_LENGTH})"
        rf" {name_it} {_AND_ALL}",
        t,
    ) or re.fullmatch(rf"{_SET_UP}?(?:a |an )?({_LENGTH}) timer {name_it} {_AND_ALL}", t)
    if m and plan_text(m[3]) is None and _length(m[3]) is None:  # "... called tea and pause"
        return _timer(m[1], "notify", m[2])
    m = re.fullmatch(  # "set a timer called pasta for 10 minutes"
        rf"{_SET_UP}?(?:a |an |my )?(?:new |another )?timer (?:called|named) {_CALLED}"
        rf" for ({_LENGTH})",
        t,
    )
    m = m or re.fullmatch(  # "set timer for tea 3 min"
        rf"{_SET_UP}?(?:a |an |my )?timer (?:for )?{_CALLED}(?<! for)(?<! in)"
        rf" (?:for |in )?({_LENGTH})",
        t,
    )
    m = m or re.fullmatch(rf"remind (?:me|us) {_ABOUT} {_THING} in ({_LENGTH})", t)
    if m:
        return _timer(m.group(2), "notify", m.group(1))
    m = re.fullmatch(
        rf"(?:remind|wake|tell) (?:me|us)(?: up)? in ({_LENGTH})(?: {_ABOUT} {_THING})?", t
    )
    if m:
        return _timer(m.group(1), "notify", m.group(2) or "", alarm=t.startswith("wake"))
    m = re.fullmatch(  # "timer 10 minutes tea"
        rf"{_SET_UP}?(?:a |an )?timer (?:for )?({_LENGTH})"
        r" (?!(?:more|left|from|longer|later|please)\b)([a-z]+(?: [a-z]+)?)",
        t,
    )
    if m and re.fullmatch(_CALLED, m.group(2)):
        return _timer(m.group(1), "notify", m.group(2))
    if (alarm := _plan_alarm(t)) is not None:
        return alarm
    m = re.fullmatch(r"(?:for )?(\d.*(?:minutes?|mins?|hours?|hrs?).*)", t)
    if m and re.fullmatch(_LENGTH, m.group(1)):  # a length alone: nothing else takes one
        return _timer(m.group(1), "notify")

    asleep = {"kind": "sleep"} if "sleep" in t else {}
    off = _OFF
    if re.fullmatch(
        rf"{off} (?:(?:all|every|both)(?: the| my| of the| of my)? (?:sleep )?timers?"
        r"|(?:the |my )?(?:sleep )?timers)|no (?:more )?timers?",
        t,
    ):
        return _cancel_timer(every=True, **asleep)
    if re.fullmatch(
        rf"{off} (?:(?:all|every|both)(?: the| my| of the| of my)? alarms?|(?:the |my )?alarms)", t
    ):  # the pasta timer is none
        return _cancel_timer(every=True, kind="alarm")
    if re.fullmatch(
        rf"{off} (?:(?:all|every|both) )?(?:the |my )?(?:timers and (?:the |my )?alarms"
        r"|alarms and (?:the |my )?timers)",
        t,
    ):
        return _cancel_timer(every=True, kind="any")
    m = re.fullmatch(
        rf"{off} (?:(?:the|my|that) )?(?:timer|alarm) (?:for|at|called|named|set for)"
        r" (?!.*\b(?:and|then)\b)(?:the |my )?([a-z0-9:]+(?: [a-z0-9]+){0,3})",
        t,
    )
    if m:  # "cancel the alarm at 7", "cancel the timer for the pasta"
        length = _length(m[1]) if re.fullmatch(_LENGTH, m[1]) else None
        return _cancel_timer(label=length[1] if length else m[1], **_said_alarm(t))
    if re.fullmatch(rf"{off} (?:(?:the|my|that) )?alarm", t):
        return _cancel_timer(kind="alarm")
    if re.fullmatch(rf"{off} (?:(?:the|my|that) )?(?:sleep )?timer", t):
        return _cancel_timer(**asleep)
    m = re.fullmatch(rf"{off} (?:(?:the|my|that) )?({_LENGTH})( sleep)? timer", t)
    if m:
        length = _length(m.group(1))
        label = length[1] if length else m.group(1)
        return _cancel_timer(label=label, **({"kind": "sleep"} if m.group(2) else {}))
    m = re.fullmatch(
        rf"{off} (?:(?:the|my|that) )?(?!.*\b(?:and|then)\b)"
        r"([a-z0-9:]+(?: [a-z0-9]+){0,3}) (?:timer|alarm)",
        t,
    )
    if m:  # "cancel the pasta timer"
        return _cancel_timer(label=m.group(1), **_said_alarm(t))

    qr = r"(?:the |a |my )?(?:pairing )?qr(?: code)?(?: on (?:the )?(?:tv|screen))?"
    if re.fullmatch(
        rf"(?:hide|remove|clear|dismiss|get rid of|turn off|take down|stop showing) {qr}", t
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="qr_control", args={"action": "hide"})])
    if re.fullmatch(rf"(?:toggle|flip) {qr}", t):
        return _plan(Intent.SYSTEM, [ActionStep(op="qr_control", args={"action": "toggle"})])
    if re.fullmatch(
        rf"(?:reset|refresh|regenerate|renew|rotate|change|new|make a new|generate a new) {qr}", t
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="qr_control", args={"action": "reset"})])
    if re.fullmatch(
        r"(?:remove|disconnect|kick(?: out)?|unpair|forget)(?: all| every)?(?: the)? other "
        r"(?:phones?|devices?)",
        t,
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="qr_control", args={"action": "clear"})])
    if re.fullmatch(
        r"(?:show|display|bring up|pull up)(?: me)?(?: the| a)?(?: pairing)? ?qr(?: code)?", t
    ) or re.fullmatch(
        r"(?:pair|add|connect)(?: a| another)? (?:friend|phone|device)s?"
        r"|how (?:do|can) i (?:pair|add|connect)(?: a| another)? (?:friend|phone|device)s?"
        r"|where(?:'s| is) the (?:pairing |qr )(?:code|qr)|pair(?: \(?qr\)?)?",
        t,
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="show_qr")])
    if re.fullmatch(
        r"(?:sleep|turn off|switch off|blank)(?: the)? (?:screen|display|tv)"
        r"|(?:turn|switch)(?: the)? (?:screen|display|tv) off|(?:the )?(?:screen|display|tv) off",
        t,
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="sleep_display")])
    if re.fullmatch(r"(?:stop|pause) (?:everything|it all|all of it)", t):
        return _media("pause", "paused")
    if t == "cancel everything":  # what can be called off are the timers and alarms
        return _cancel_timer(every=True, kind="any")
    if re.fullmatch(r"play ?(?:/|or|and)? ?pause", t):  # what the button is called
        return _media("play_pause")
    if re.fullmatch(
        r"(?:wake(?: up)?|turn on|switch on|turn back on)(?: the)? (?:screen|display|tv)"
        r"|(?:turn|switch|wake)(?: the)? (?:screen|display|tv) (?:back on|on|up)"
        r"|(?:the )?(?:screen|display|tv) (?:back )?on",
        t,
    ):
        return _plan(Intent.SYSTEM, [ActionStep(op="wake_display")])
    return _power_phrase(t) or _plan_number_words(t)


_WITH_NUMBERS = {"timer_start", "timer_add", "timer_cancel", "volume_set", "media_key", "seek"}


def _plan_number_words(t: str) -> IntentPlan | None:
    """ "volume thirty", "set a timer for five minutes"."""
    digits = _digits(t)
    plan = _plan_single(digits) if digits != t else None
    return plan if plan is not None and plan.steps[0].op in _WITH_NUMBERS else None


# The PC itself, never "the TV" or "the screen" (those blank the display instead).
_PC = r"(?:the |my |this )?(?:pc|computer|laptop)"


def _power_phrase(t: str) -> IntentPlan | None:
    """Lock / sleep / shut down the PC: only these explicit words, never the AI's guess."""
    if re.fullmatch(rf"lock(?: up)? (?:{_PC}|(?:the )?windows)|lock (?:the )?screen", t):
        return _power("lock")
    if re.fullmatch(rf"(?:put|send) {_PC} to sleep|sleep {_PC}|{_PC} go to sleep", t):
        return _power("sleep")
    if re.fullmatch(
        rf"(?:cancel|stop|abort|undo)(?: the)? (?:shut ?down|power off)(?: of {_PC})?"
        rf"|(?:don'?t|do not) (?:shut ?down|turn off|power off)(?: {_PC})?",
        t,
    ):
        return _power("cancel_shutdown")
    if re.fullmatch(
        rf"(?:shut ?down|turn off|power off|power down|switch off) {_PC}"
        rf"|(?:shut|turn|power|switch) {_PC} (?:down|off)",
        t,
    ):
        return _power("shutdown")
    return None


def plan_button(
    action: QuickAction, args: dict[str, str | int | float | bool] | None = None
) -> IntentPlan:
    """Map a Quick Deck button to its single-step plan."""
    if action in ("volume_set", "seek_to"):
        raise ValueError(f"{action} is a slider: the service applies it directly")
    if action == "buy":
        raise ValueError("buy is handled by the service (licensing), never by the agent")
    if action == "invite":
        raise ValueError("invite is handled by the service (pairing codes), never by the agent")
    if action in (
        *("tab_activate", "tab_close", "tab_reopen"),
        *("buttons_share", "button_unshare", "set_role", "phone_remove", "set_name"),
    ):
        raise ValueError(f"{action} is handled by the service, never by the agent")
    if action == "timer_seen":
        return _seen(str((args or {}).get("timer_id", "")))
    if action == "timer_cancel":
        timer_id = str((args or {}).get("timer_id", ""))
        return _plan(Intent.TIMER, [ActionStep(op="timer_cancel", args={"timer_id": timer_id})])
    if action == "open_url":
        url = str((args or {}).get("url", ""))
        return _plan(Intent.NAVIGATE, [ActionStep(op="open_url", args={"url": url})])
    if action.startswith("pc_"):
        return _power(action.removeprefix("pc_"))
    table: dict[str, IntentPlan] = {
        "play_pause": _media("play_pause"),
        "next": _media("next"),
        "prev": _media("prev"),
        "vol_up": _volume_key("vol_up"),
        "vol_down": _volume_key("vol_down"),
        "mute": _mute("toggle"),
        "fullscreen": _plan(
            Intent.FULLSCREEN, [ActionStep(op="fullscreen", expect="is_fullscreen")]
        ),
        "skip_ad": _plan(Intent.MEDIA_CONTROL, [ActionStep(op="close_ad", expect="no_ad")]),
        "close_tab": _plan(Intent.TAB, [ActionStep(op="close_tab")]),
        "seek_fwd_10": _seek(10),
        "seek_back_10": _seek(-10),
        "sleep_display": _plan(Intent.SYSTEM, [ActionStep(op="sleep_display")]),
        "show_qr": _plan(Intent.SYSTEM, [ActionStep(op="show_qr")]),
        "panic": _media("pause", "paused"),
        "back": _browser("back"),
        "forward": _browser("forward"),
        "reload": _browser("reload"),
        "new_tab": _browser("new_tab"),
        "next_tab": _browser("next_tab"),
        "prev_tab": _browser("prev_tab"),
        "scroll_up": _browser("scroll_up"),
        "scroll_down": _browser("scroll_down"),
        "subtitles": _subtitles("toggle"),
        "exit_fullscreen": _browser("exit_fullscreen"),
        "duplicate_tab": _browser("duplicate_tab"),
    }
    return table[action]
