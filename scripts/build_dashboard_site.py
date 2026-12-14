"""Build the owner's stats dashboard as a static site for Cloudflare Pages.

    python scripts/build_dashboard_site.py <out dir>

The page holds no numbers and no key: it fetches them from the relay's stats address with the
stats key, which only the owner's browsers hold (scripts/dashboard_link.py). Anyone else who opens
it sees an empty page asking to connect, or made-up sample data. On top of that the site gets a
strict Content-Security-Policy (its one inline script allowed by hash, network only to a relay's
stats address), is kept out of search engines, and is never framed or sent as a referrer.
"""

from __future__ import annotations

import base64
import hashlib
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / "dashboard" / "index.html"
_INLINE_SCRIPT = re.compile(r"<script>(.*?)</script>", re.DOTALL)


def script_hashes(html: str) -> list[str]:
    return [
        "'sha256-" + base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode() + "'"
        for body in _INLINE_SCRIPT.findall(html)
    ]


def headers(html: str) -> str:
    csp = "; ".join(
        [
            "default-src 'none'",
            "script-src " + " ".join(script_hashes(html)),
            "style-src 'unsafe-inline'",
            "img-src data:",
            "connect-src https://*.lambda-url.us-east-2.on.aws",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
        ]
    )
    return (
        "/*\n"
        f"  Content-Security-Policy: {csp}\n"
        "  X-Robots-Tag: noindex, nofollow\n"
        "  Referrer-Policy: no-referrer\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()\n"
        "  Cache-Control: no-cache\n"
    )


def build(out: Path) -> None:
    html = PAGE.read_text(encoding="utf-8")
    if "<script src" in html:
        raise SystemExit("dashboard/index.html must keep its script inline (the CSP hashes it)")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    (out / "index.html").write_text(html, encoding="utf-8", newline="\n")
    (out / "_headers").write_text(headers(html), encoding="utf-8", newline="\n")
    (out / "robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]))
    print(f"built {sys.argv[1]}")
