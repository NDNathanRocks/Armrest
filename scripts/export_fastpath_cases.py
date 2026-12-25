"""Write shared/fixtures/fastpath_cases.json: what the desktop fast path makes of each phrase.

The browser extension has no Python, so it carries a TypeScript port of pc-daemon/agent/fastpath.py
(browser-extension/src/agent/fastpath.ts). Its tests replay these cases, so a phrase means the
same on every agent. Add phrases to shared/fixtures/fastpath_phrases.txt, then run:

    python scripts/export_fastpath_cases.py          # rewrite the cases
    python scripts/export_fastpath_cases.py --check  # CI: fail if they are out of date
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, get_args

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pc-daemon"))

from agent.fastpath import plan_button, plan_text, plan_without_ai  # noqa: E402
from agent.state import IntentPlan  # noqa: E402
from contracts import QuickAction  # noqa: E402
from executors.subtitles import LANGUAGES, SPOKEN_LANGUAGES  # noqa: E402

PHRASES = ROOT / "shared" / "fixtures" / "fastpath_phrases.txt"
NO_AI = ROOT / "shared" / "fixtures" / "without_ai_phrases.txt"
CASES = ROOT / "shared" / "fixtures" / "fastpath_cases.json"
# the extension's copy of the language names (subtitles in any language, on any agent)
LANGS = ROOT / "browser-extension" / "src" / "agent" / "languages.gen.json"
# applied by the service, never planned (fastpath.plan_button refuses them)
NOT_PLANNED = {
    "volume_set",
    "seek_to",
    "buy",
    "invite",
    "tab_activate",
    "tab_close",
    "tab_reopen",
    "buttons_share",
    "button_unshare",
    "set_role",
    "phone_remove",
    "set_name",
}


def plan_dict(plan: IntentPlan | None) -> dict[str, Any] | None:
    if plan is None:
        return None
    return {
        "intent": plan.intent.value,
        "slots": plan.slots,
        "steps": [
            {"op": s.op, "args": s.args, **({"expect": s.expect} if s.expect else {})}
            for s in plan.steps
        ],
    }


def build() -> str:
    phrases = [p for p in PHRASES.read_text(encoding="utf-8").splitlines() if p.strip()]
    no_ai = [p for p in NO_AI.read_text(encoding="utf-8").splitlines() if p.strip()]
    buttons = [a for a in get_args(QuickAction) if a not in NOT_PLANNED]
    data = {
        "_generated_by": "scripts/export_fastpath_cases.py from pc-daemon/agent/fastpath.py",
        "spoken_languages": SPOKEN_LANGUAGES,
        "languages": {code: list(names) for code, names in LANGUAGES.items()},
        "phrases": [{"text": p, "plan": plan_dict(plan_text(p))} for p in phrases],
        "without_ai": [{"text": p, "plan": plan_dict(plan_without_ai(p))} for p in no_ai],
        "buttons": [
            {"action": a, "plan": plan_dict(plan_button(a, {"url": "https://example.com/"}))}
            for a in buttons
        ],
    }
    return json.dumps(data, indent=1, ensure_ascii=False, sort_keys=False) + "\n"


def languages() -> str:
    data = {
        "spoken": SPOKEN_LANGUAGES,
        "names": {code: list(names) for code, names in LANGUAGES.items()},
    }
    return json.dumps(data, indent=1, ensure_ascii=False) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    outputs = {CASES: build(), LANGS: languages()}
    if args.check:
        stale = [p for p, text in outputs.items() if not p.exists() or p.read_text("utf-8") != text]
        if stale:
            print("fastpath cases: out of date, run python scripts/export_fastpath_cases.py")
            return 1
        print("fastpath cases: up to date")
        return 0
    for path, text in outputs.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
