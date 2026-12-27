"""The PC window draws the phone's icons: the shapes are copied, so they must stay the same."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

pytest.importorskip("PySide6")

from PySide6.QtWidgets import QApplication  # noqa: E402

from control.icons import PC_ONLY, SHAPES, icon_pixmap  # noqa: E402

PHONE = Path(__file__).parents[2] / "web-remote" / "src" / "components" / "Icon.tsx"


@pytest.fixture(scope="module", autouse=True)
def qapp() -> object:
    return QApplication.instance() or QApplication([])


@pytest.mark.parametrize("name", sorted(set(SHAPES) - PC_ONLY))
def test_a_shape_is_the_phones(name: str) -> None:
    found = re.search(
        rf"^  {name}: (.*?)^  (?:\w+:|/\*\*)", PHONE.read_text("utf-8"), re.DOTALL | re.MULTILINE
    )
    assert found, f"the phone has no icon {name}"
    drawn = re.findall(r' (?:d|points)="([^"]+)"', SHAPES[name])
    assert drawn == re.findall(r' (?:d|points)="([^"]+)"', found.group(1))


@pytest.mark.parametrize("name", sorted(SHAPES))
def test_it_draws_in_the_colour_asked_for(name: str) -> None:
    image = icon_pixmap(name, "#ff0000", 24).toImage()
    seen = [image.pixelColor(x, y) for x in range(image.width()) for y in range(image.height())]
    solid = [c for c in seen if c.alpha() > 250]
    assert len(solid) > 20 and all(
        c.red() > 240 and c.green() < 12 and c.blue() < 12 for c in solid
    )
