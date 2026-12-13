from __future__ import annotations

from pathlib import Path

import pytest

from support import AgentEnv, make_env
from telemetry import Telemetry


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Run the sync-Playwright e2e tests last.

    sync Playwright leaves an event loop running in the process, after which anything that calls
    asyncio.run() (the real-Edge integration fixtures) fails with "cannot be called from a
    running event loop". Each group passes alone; this keeps a full run clean.

    The session's own Playwright driver (the ``pw`` fixture, behind ``browser`` and ``phone``)
    stays open until the run ends, so the tests using it come after every other e2e test: one
    that opens its own sync_playwright() or calls asyncio.run() must run before that loop exists.
    """

    def order(item: pytest.Item) -> tuple[bool, bool]:
        e2e = "/e2e/" in item.nodeid.replace("\\", "/")
        holds_driver = "pw" in getattr(item, "fixturenames", ())
        return e2e, holds_driver

    items.sort(key=order)


@pytest.fixture
def telemetry_dir(tmp_path: Path) -> Path:
    return tmp_path / "telemetry"


@pytest.fixture
def telemetry(telemetry_dir: Path) -> Telemetry:
    return Telemetry(telemetry_dir)


@pytest.fixture
def env() -> AgentEnv:
    return make_env()
