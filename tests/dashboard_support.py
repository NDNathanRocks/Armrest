"""scripts/build_dashboard_site.py for the tests (scripts/ is not a package)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "build_dashboard_site",
    Path(__file__).resolve().parents[1] / "scripts" / "build_dashboard_site.py",
)
assert _spec and _spec.loader
_site = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_site)

build = _site.build
PAGE: Path = _site.PAGE
