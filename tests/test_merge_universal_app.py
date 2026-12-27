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


def _joined(a: Path, b: Path, out: Path) -> None:
    out.write_bytes(FAT)


def test_a_library_only_one_architecture_needs_is_copied(tmp_path: Path) -> None:
    """A wheel may bring a library for one architecture only (libiomp5, libX11 on Intel)."""
    arm = build(tmp_path / "a", THIN_ARM)
    intel = build(tmp_path / "b", THIN_X86)
    (intel / "Contents" / "Frameworks" / "libiomp5.dylib").write_bytes(THIN_X86)
    out = tmp_path / "u" / "Armrest.app"
    merge_app.merge(arm, intel, out, lipo=_joined)
    assert (out / "Contents" / "Frameworks" / "libiomp5.dylib").read_bytes() == THIN_X86


@pytest.mark.parametrize(
    ("name", "content"),
    [("av/_core.abi3.so", THIN_X86), ("libnote.dylib", b"not a library")],
)
def test_a_module_missing_from_one_build_still_stops_the_merge(
    tmp_path: Path, name: str, content: bytes
) -> None:
    arm = build(tmp_path / "a", THIN_ARM)
    intel = build(tmp_path / "b", THIN_X86)
    path = intel / "Contents" / "Frameworks" / name
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(content)
    with pytest.raises(SystemExit, match=path.name):
        merge_app.merge(arm, intel, tmp_path / "u" / "Armrest.app", lipo=_joined)


def test_a_link_goes_with_the_library_it_points_to(tmp_path: Path) -> None:
    arm = build(tmp_path / "a", THIN_ARM)
    intel = build(tmp_path / "b", THIN_X86)
    modules = intel / "Contents" / "Frameworks" / "ossl-modules"
    modules.mkdir()
    (modules / "legacy.dylib").write_bytes(THIN_X86)
    links = intel / "Contents" / "Resources"
    try:
        target = Path("../Frameworks/ossl-modules")  # Windows follows only its own slashes
        os.symlink(target, links / "ossl-modules", target_is_directory=True)
    except OSError:
        pytest.skip("Windows makes links only with developer mode on")
    out = tmp_path / "u" / "Armrest.app"
    merge_app.merge(arm, intel, out, lipo=_joined)
    assert (out / "Contents" / "Resources" / "ossl-modules").is_symlink()
    os.symlink(Path("../Info.plist"), links / "stray")
    with pytest.raises(SystemExit, match="stray"):
        merge_app.merge(arm, intel, out, lipo=_joined)


def test_labels_that_name_the_architecture_may_differ(tmp_path: Path) -> None:
    arm = build(tmp_path / "a", THIN_ARM)
    intel = build(tmp_path / "b", THIN_X86)
    bom = Path("Contents/Resources/cryptography-51.0.1.dist-info/sboms")
    driver = Path("Contents/Resources/playwright/driver")
    for app, arch in ((arm, "arm64"), (intel, "universal2")):
        for folder, name in ((bom, "rust.json"), (driver, "README.md")):
            (app / folder).mkdir(parents=True)
            (app / folder / name).write_text(arch)
    (arm / bom / "sbom.json").write_text("arm64 only")
    out = tmp_path / "u" / "Armrest.app"
    merge_app.merge(arm, intel, out, lipo=_joined)
    assert (out / driver / "README.md").read_text() == "arm64"
    assert (out / bom / "sbom.json").is_file()
