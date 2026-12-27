"""Join an arm64 and an x86_64 Armrest.app into one universal app (Apple silicon and Intel).

Some of the app's Python wheels (ctranslate2, onnxruntime, av) only exist per architecture, so
PyInstaller cannot build a universal app in one go. Each architecture is built on its own Mac,
then this walks the two bundles side by side:

- a Mach-O file in both builds -> ``lipo -create`` (one file, both architectures);
  already-universal files (Qt, Sparkle) are copied as they are;
- any other file -> copied; it must be the same in both builds, apart from PyInstaller's
  per-build archive files, the labels that name an architecture and the seals of the signatures,
  which are taken from the arm64 build (the app is signed again afterwards);
- a shared library (.dylib) in only one build -> copied: some wheels bring one for one architecture
  only, and only that half of the app asks for it. It is named in the build log;
- any other file in only one build, a Python module above all -> a mistake in a build: stop, and
  name it.

python scripts/merge_universal_app.py ARM64.app X86_64.app OUT.app
"""

from __future__ import annotations

import filecmp
import os
import shutil
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

MACHO_MAGICS = {
    b"\xfe\xed\xfa\xce",
    b"\xce\xfa\xed\xfe",
    b"\xfe\xed\xfa\xcf",
    b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe",  # universal ("fat"); also Java class files, never in this app
    b"\xbe\xba\xfe\xca",
}
# Files PyInstaller writes per build that legitimately differ (bytecode archives, timestamps)
PER_BUILD = {"base_library.zip", "PYZ-00.pyz"}


def per_build(rel: Path) -> bool:
    """May differ: archives, a wheel's WHEEL, RECORD and parts lists (they name its architecture and
    hashes), the Playwright driver's one-line label, and _CodeSignature (hashes of the code, which
    PyInstaller seals per build)."""
    return (
        rel.name in PER_BUILD
        or (rel.parent.suffix == ".dist-info" and rel.name in ("WHEEL", "RECORD"))
        or (rel.parent.name == "sboms" and rel.parent.parent.suffix == ".dist-info")
        or rel.parts[-3:] == ("playwright", "driver", "README.md")
        or "_CodeSignature" in rel.parts
    )


def is_macho(path: Path) -> bool:
    try:
        with path.open("rb") as f:
            return f.read(4) in MACHO_MAGICS
    except OSError:
        return False


def is_fat(path: Path) -> bool:
    with path.open("rb") as f:
        return f.read(4) in {b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca"}


def walk(root: Path) -> Iterator[Path]:
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        here = Path(dirpath)
        for name in sorted(dirnames):
            if (here / name).is_symlink():
                yield (here / name).relative_to(root)
        for name in sorted(filenames):
            yield (here / name).relative_to(root)


def one_architecture(path: Path) -> bool:
    """A shared library, or a link to one or to a folder of them: fine in one build only."""
    if path.is_dir():
        files = [p for p in path.rglob("*") if not p.is_dir()]
        return bool(files) and all(one_architecture(p) for p in files)
    return path.resolve().suffix == ".dylib" and is_macho(path)


Lipo = Callable[[Path, Path, Path], None]


def _lipo(a: Path, b: Path, out: Path) -> None:
    subprocess.run(["lipo", "-create", str(a), str(b), "-output", str(out)], check=True)  # noqa: S603, S607


def merge(arm: Path, intel: Path, out: Path, lipo: Lipo = _lipo) -> list[str]:
    """Merge two app bundles; returns what was lipo'd (for the build log)."""
    arm_files = set(walk(arm))
    intel_files = set(walk(intel))
    single = {p: arm if p in arm_files else intel for p in arm_files ^ intel_files}
    wrong = sorted(
        str(p) for p, app in single.items() if not per_build(p) and not one_architecture(app / p)
    )
    if wrong:
        raise SystemExit("files in only one build:\n  " + "\n  ".join(wrong))
    if out.exists():
        shutil.rmtree(out)
    merged: list[str] = []
    for rel in sorted(arm_files | intel_files):
        src_a, src_b, dst = arm / rel, intel / rel, out / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if rel in single:
            print(f"only in {single[rel].parent.name}: {rel}")
            shutil.copy2(single[rel] / rel, dst, follow_symlinks=False)
            continue
        if src_a.is_symlink():
            os.symlink(os.readlink(src_a), dst)
            continue
        if is_macho(src_a) and is_macho(src_b):
            if is_fat(src_a) and is_fat(src_b):
                shutil.copy2(src_a, dst)  # already universal in both: they differ only by signature
            else:
                lipo(src_a, src_b, dst)
                shutil.copymode(src_a, dst)
                merged.append(str(rel))
            continue
        if not per_build(rel) and not filecmp.cmp(src_a, src_b, shallow=False):
            raise SystemExit(f"{rel} differs between the builds and is not a Mach-O file")
        shutil.copy2(src_a, dst)
    return merged


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    arm, intel, out = (Path(a) for a in sys.argv[1:])
    merged = merge(arm, intel, out)
    print(f"universal app: {out} ({len(merged)} files joined with lipo)")


if __name__ == "__main__":
    main()
