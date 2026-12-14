"""The hosted dashboard (scripts/build_dashboard_site.py): locked down, and holding nothing private."""

from __future__ import annotations

import base64
import hashlib
import re
from pathlib import Path

from dashboard_support import PAGE, build


def test_the_site_is_locked_down_and_its_csp_matches_the_page(tmp_path: Path) -> None:
    build(tmp_path)
    html = (tmp_path / "index.html").read_text(encoding="utf-8")
    headers = (tmp_path / "_headers").read_text(encoding="utf-8")
    body = re.search(r"<script>(.*?)</script>", html, re.DOTALL)
    assert body is not None
    digest = base64.b64encode(hashlib.sha256(body[1].encode()).digest()).decode()
    assert f"script-src 'sha256-{digest}'" in headers  # only this exact script may run
    assert "default-src 'none'" in headers and "frame-ancestors 'none'" in headers
    assert "connect-src https://*.lambda-url.us-east-2.on.aws" in headers
    assert "X-Robots-Tag: noindex" in headers
    assert (tmp_path / "robots.txt").read_text() == "User-agent: *\nDisallow: /\n"


def test_the_page_in_the_repo_holds_no_address_or_key() -> None:
    html = PAGE.read_text(encoding="utf-8")
    assert not re.search(r"https://(?!xxxx\.)[a-z0-9]+\.lambda-url\.", html)  # placeholder only
    assert "Bearer " not in html.replace("`Bearer ${cfg.token}`", "")
    key = Path.home() / ".armrest" / "stats-token.txt"
    if key.exists():
        assert key.read_text().strip() not in html
