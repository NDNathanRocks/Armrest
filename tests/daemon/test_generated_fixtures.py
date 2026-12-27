"""The generated files the other agents rely on are current, and their generators still run.

CI runs these scripts with --check too; here they fail in the quick suite, before a push. A new
QuickAction the service handles itself must be listed in export_fastpath_cases.NOT_PLANNED, or
the exporter crashes on plan_button's refusal.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    "script", ["export_fastpath_cases.py", "export_site_scripts.py", "export_tokens.py"]
)
def test_generated_files_are_current(script: str) -> None:
    proc = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / script), "--check"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
