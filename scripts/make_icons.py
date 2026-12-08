"""Generate the PWA icons into web-remote/public/icons (run once; outputs are committed).

python scripts/make_icons.py
python scripts/make_icons.py --msix DIR     # the Windows package tiles (installer/build_msix.ps1)
python scripts/make_icons.py --extension    # browser-extension/public/icons (committed)
python scripts/make_icons.py --mac DIR      # the Mac app's .iconset and menu-bar template images
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "web-remote" / "public" / "icons"
BG = (11, 13, 18)
ACCENT = (14, 165, 233)
LIGHT = (232, 234, 240)


def draw(size: int, *, maskable: bool) -> Image.Image:
    """A sofa-remote glyph: rounded body, a lit screen dot and a row of buttons."""
    img = Image.new("RGB", (size, size), BG)
    d = ImageDraw.Draw(img)
    # maskable icons keep important content inside the central 80% safe zone
    scale = 0.62 if maskable else 0.74
    w, h = size * scale * 0.56, size * scale
    x0, y0 = (size - w) / 2, (size - h) / 2
    d.rounded_rectangle(
        [x0, y0, x0 + w, y0 + h],
        radius=w * 0.28,
        fill=(30, 36, 48),
        outline=ACCENT,
        width=max(2, size // 64),
    )
    cx = size / 2
    d.ellipse([cx - w * 0.2, y0 + h * 0.12, cx + w * 0.2, y0 + h * 0.12 + w * 0.4], fill=ACCENT)
    for row in range(3):
        for col in range(2):
            bx = cx + (col - 0.5) * w * 0.42
            by = y0 + h * (0.5 + row * 0.15)
            r = w * 0.08
            d.ellipse([bx - r, by - r, bx + r, by + r], fill=LIGHT)
    return img


# Windows package tiles: file name -> (width, height). Wide tiles centre the square glyph.
MSIX_ASSETS = {
    "StoreLogo.png": (50, 50),
    "Square44x44Logo.png": (44, 44),
    "Square44x44Logo.targetsize-256_altform-unplated.png": (256, 256),
    "Square150x150Logo.png": (150, 150),
    "Wide310x150Logo.png": (310, 150),
    "SplashScreen.png": (620, 300),
}


def msix_assets(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for name, (w, h) in MSIX_ASSETS.items():
        img = Image.new("RGB", (w, h), BG)
        side = min(w, h)
        img.paste(draw(side, maskable=False), ((w - side) // 2, (h - side) // 2))
        img.save(out / name)


def tile(size: int, *, pad: float) -> Image.Image:
    """The glyph on a rounded dark square with transparent margins (store and app icons),
    drawn 4x larger and scaled down so small sizes stay smooth."""
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    inset = round(big * pad)
    side = big - 2 * inset
    mask = Image.new("L", (side, side), 0)
    corner = side * 0.225
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, side - 1, side - 1], radius=corner, fill=255)
    img.paste(draw(side, maskable=False), (inset, inset), mask)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def extension_icons() -> None:
    out = OUT.parent.parent.parent / "browser-extension" / "public" / "icons"
    out.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        # Chrome's guidance: a 128 px icon is 96 px of artwork with 16 px of transparent margin
        tile(size, pad=0.125 if size >= 48 else 0.0).save(out / f"icon-{size}.png")
    print(f"wrote extension icons to {out}")


def menu_bar_template(size: int) -> Image.Image:
    """macOS menu-bar icon: black on transparent (a "template image"; macOS tints it)."""
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w, h = big * 0.42, big * 0.86
    x0, y0 = (big - w) / 2, (big - h) / 2
    stroke = round(big * 0.08)
    d.rounded_rectangle(
        [x0, y0, x0 + w, y0 + h], radius=w * 0.3, outline=(0, 0, 0, 255), width=stroke
    )
    cx = big / 2
    r = w * 0.17
    d.ellipse([cx - r, y0 + h * 0.2 - r, cx + r, y0 + h * 0.2 + r], fill=(0, 0, 0, 255))
    for row in range(2):
        by = y0 + h * (0.55 + row * 0.2)
        d.ellipse([cx - r * 0.8, by - r * 0.8, cx + r * 0.8, by + r * 0.8], fill=(0, 0, 0, 255))
    return img.resize((size, size), Image.Resampling.LANCZOS)


def mac_assets(out: Path) -> None:
    iconset = out / "Armrest.iconset"
    iconset.mkdir(parents=True, exist_ok=True)
    for base in (16, 32, 128, 256, 512):
        # Apple's grid: the rounded square fills about 80% of the canvas
        tile(base, pad=0.1).save(iconset / f"icon_{base}x{base}.png")
        tile(base * 2, pad=0.1).save(iconset / f"icon_{base}x{base}@2x.png")
    menu_bar_template(18).save(out / "menubarTemplate.png")
    menu_bar_template(36).save(out / "menubarTemplate@2x.png")
    print(f"wrote {iconset} and the menu-bar template images")


def main() -> None:
    if sys.argv[1:2] == ["--msix"]:
        msix_assets(Path(sys.argv[2]))
        return
    if sys.argv[1:2] == ["--extension"]:
        extension_icons()
        return
    if sys.argv[1:2] == ["--mac"]:
        mac_assets(Path(sys.argv[2]))
        return
    OUT.mkdir(parents=True, exist_ok=True)
    draw(192, maskable=False).save(OUT / "icon-192.png")
    draw(512, maskable=False).save(OUT / "icon-512.png")
    draw(512, maskable=True).save(OUT / "maskable-512.png")
    draw(180, maskable=False).save(OUT / "apple-touch-icon.png")
    print(f"wrote icons to {OUT}")


if __name__ == "__main__":
    main()
