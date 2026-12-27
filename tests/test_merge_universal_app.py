"""scripts/merge_universal_app.py: two per-architecture app builds become one universal app."""

from __future__ import annotations

import contextlib
import importlib.util
import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "merge_app", ROOT / "scripts" / "merge_universal_app.py"
)
assert spec and spec.loader
merge_app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(merge_app)

THIN_ARM = b"\xcf\xfa\xed\xfe" + b"arm64"
THIN_X86 = b"\xcf\xfa\xed\xfe" + b"x86_64"
FAT = b"\xca\xfe\xba\xbe" + b"both"


def build(root: Path, binary: bytes, *, extra: str | None = None) -> Path:
    app = root / "Armrest.app"
    (app / "Contents" / "MacOS").mkdir(parents=True)
    (app / "Contents" / "Frameworks" / "Qt.framework").mkdir(parents=True)
    (app / "Contents" / "MacOS" / "Armrest").write_bytes(binary)
    (app / "Contents" / "Frameworks" / "Qt.framework" / "Qt").write_bytes(FAT)
    (app / "Contents" / "Info.plist").write_text("<plist/>")
    (app / "Contents" / "Resources").mkdir()
    (app / "Contents" / "Resources" / "base_library.zip").write_bytes(
        b"PK" + binary
    )  # differs per build
    for name in ("ctranslate2-4.9.5.dist-info/WHEEL", "_CodeSignature/CodeResources"):
        path = app / "Contents" / name  # both name what was built: they differ per build too
        path.parent.mkdir()
        path.write_bytes(b"for " + binary[4:])
    # frameworks use symlinks; Windows only makes them with developer mode on
    with contextlib.suppress(OSError):
        os.symlink("Qt.framework/Qt", app / "Contents" / "Frameworks" / "QtLink")
    if extra:
        (app / "Contents" / extra).write_text("x")
    return app


def test_thin_binaries_are_joined_and_the_rest_copied(tmp_path: Path) -> None:
    arm = build(tmp_path / "a", THIN_ARM)
    intel = build(tmp_path / "b", THIN_X86)
    joined: list[tuple[bytes, bytes]] = []

    def lipo(a: Path, b: Path, out: Path) -> None:
        joined.append((a.read_bytes(), b.read_bytes()))
        out.write_bytes(FAT)

    out = tmp_path / "u" / "Armrest.app"
    merged = merge_app.merge(arm, intel, out, lipo=lipo)
    assert merged == [str(Path("Contents/MacOS/Armrest"))]
    assert joined == [(THIN_ARM, THIN_X86)]
    assert (out / "Contents" / "Frameworks" / "Qt.framework" / "Qt").read_bytes() == FAT
    link = arm / "Contents" / "Frameworks" / "QtLink"
    assert (out / "Contents" / "Frameworks" / "QtLink").is_symlink() == link.is_symlink()
    assert (out / "Contents" / "Info.plist").read_text() == "<plist/>"


def test_a_text_that_differs_stops_the_merge(tmp_path: Path) -> None:
    arm = build(tmp_path / "a", THIN_ARM, extra="notes.txt")
    intel = build(tmp_path / "b", THIN_X86, extra="notes.txt")
    (intel / "Contents" / "notes.txt").write_text("y")
    out = tmp_path / "u" / "Armrest.app"
    with pytest.raises(SystemExit, match="notes.txt differs"):
        merge_app.merge(arm, intel, out, lipo=lambda a, b, o: o.write_bytes(FAT))


def test_a_file_in_only_one_build_stops_the_merge(tmp_path: Path) -> None:
    arm = build(tmp_path / "a", THIN_ARM, extra="stray.txt")
    intel = build(tmp_path / "b", THIN_X86)
    with pytest.raises(SystemExit, match="stray.txt"):
        merge_app.merge(arm, intel, tmp_path / "u" / "Armrest.app", lipo=lambda a, b, o: None)
