"""Generate the PWA icons into web-remote/public/icons (run once; outputs are committed).

python scripts/make_icons.py
python scripts/make_icons.py --msix DIR     # the Windows package tiles (installer/build_msix.ps1)
python scripts/make_icons.py --extension    # browser-extension/public/icons (committed)
python scripts/make_icons.py --window       # the PC window's tick marks (committed)
python scripts/make_icons.py --mac DIR      # the Mac app's .iconset and menu-bar template images
python scripts/make_icons.py --windows DIR  # the app's .ico and the installer artwork (build.ps1)
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pc-daemon"))
import design  # noqa: E402 - the colours every surface shares (shared/design/tokens.json)

OUT = ROOT / "web-remote" / "public" / "icons"
ASSETS = ROOT / "pc-daemon" / "assets"


def _rgb(value: str) -> tuple[int, int, int]:
    return int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)


BG, LAMP, INK = _rgb(design.CANVAS), _rgb(design.ACCENT), _rgb(design.INK)


def draw(size: int, *, maskable: bool) -> Image.Image:
    """A lamp-lit remote on a dark room: one big button and four small ones, plain enough to be
    told apart at 16 px. The PC app draws the same shape (control/qt_common.app_icon_pixmap)."""
    big = size * 4
    img = Image.new("RGB", (big, big), BG)
    d = ImageDraw.Draw(img)
    # maskable icons keep important content inside the central 80% safe zone
    h = big * (0.6 if maskable else 0.74)
    w = h * 0.54
    cx, y0 = big / 2, (big - h) / 2
    d.rounded_rectangle([cx - w / 2, y0, cx + w / 2, y0 + h], radius=w * 0.3, fill=LAMP)

    def dot(x: float, y: float, r: float) -> None:
        d.ellipse([x - r, y - r, x + r, y + r], fill=INK)

    dot(cx, y0 + h * 0.27, w * 0.24)
    for by in (y0 + h * 0.62, y0 + h * 0.8):
        dot(cx - w * 0.2, by, w * 0.1)
        dot(cx + w * 0.2, by, w * 0.1)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def chevron(color: str) -> Image.Image:
    """The arrow of a drop-down list, drawn large for the high-resolution screens."""
    big = Image.new("RGBA", (192, 192), (0, 0, 0, 0))
    draw = ImageDraw.Draw(big)
    draw.line([(48, 76), (96, 124), (144, 76)], fill=color, width=18, joint="curve")
    for x, y in ((48, 76), (144, 76)):
        draw.ellipse((x - 9, y - 9, x + 9, y + 9), fill=color)
    return big.resize((48, 48), Image.Resampling.LANCZOS)


def tick(color: str) -> Image.Image:
    """The mark in the PC window's checkboxes."""
    img = Image.new("RGBA", (144, 144), (*_rgb(color), 0))
    points = [(34, 76), (62, 104), (112, 44)]
    d = ImageDraw.Draw(img)
    d.line(points, fill=(*_rgb(color), 255), width=20, joint="curve")
    for x, y in points:
        d.ellipse([x - 10, y - 10, x + 10, y + 10], fill=(*_rgb(color), 255))
    return img.resize((18, 18), Image.Resampling.LANCZOS)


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


CANVAS, GLOW = _rgb(design.CANVAS), 0.42
TEXT, MUTED = _rgb(design.FG), _rgb(design.MUTED)
# The wizard's side image keeps 164:314; one file per DPI step (Inno Setup picks the closest).
WIZARD_SIZES = ((202, 386), (336, 643), (430, 824))
SMALL_SIZES = (58, 97, 124)


def _font(size: int, *, bold: bool = False) -> ImageFont.FreeTypeFont:
    name = "Bold" if bold else "Regular"
    return ImageFont.truetype(str(ASSETS / "fonts" / f"FamiljenGrotesk-{name}.ttf"), size)


def backdrop(w: int, h: int) -> Image.Image:
    """The phone's background: one lamp above a dark room."""
    img = Image.new("RGB", (w, h), CANVAS)
    glow = Image.new("RGB", (w, h), (0, 0, 0))
    ImageDraw.Draw(glow).ellipse(
        [w * -0.25, h * -0.3, w * 1.25, h * 0.34], fill=tuple(int(c * GLOW) for c in LAMP)
    )
    return ImageChops.add(img, glow.filter(ImageFilter.GaussianBlur(w * 0.3)))


def wizard_image(w: int, h: int) -> Image.Image:
    """The Welcome / Finished pages' side panel: the lamp, the app's tile, its name and tagline."""
    img = backdrop(w, h).convert("RGBA")
    side = round(w * 0.46)
    icon = tile(side, pad=0.0)
    shadow = Image.new("RGBA", (side * 2, side * 2), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [side // 2, side // 2 + side // 10, side * 3 // 2, side * 3 // 2 + side // 10],
        radius=side * 0.225,
        fill=(0, 0, 0, 150),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(side * 0.12))
    top = round(h * 0.34) - side // 2
    img.alpha_composite(shadow, ((w - side * 2) // 2, top - side // 2))
    img.alpha_composite(icon, ((w - side) // 2, top))
    d = ImageDraw.Draw(img)
    title, tag = _font(round(w * 0.135), bold=True), _font(round(w * 0.058))
    y = top + side + round(h * 0.05)
    d.text((w / 2, y), "Armrest", font=title, fill=TEXT, anchor="mt")
    y += round(w * 0.135 * 1.35)
    for line in ("Your PC,", "within arm's reach"):
        d.text((w / 2, y), line, font=tag, fill=MUTED, anchor="mt")
        y += round(w * 0.058 * 1.45)
    return img.convert("RGB")


def windows_assets(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    big = tile(256, pad=0.0)
    big.save(out / "Armrest.ico", sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
    for w, h in WIZARD_SIZES:
        wizard_image(w, h).save(out / f"wizard-{w}.png")
    for size in SMALL_SIZES:
        tile(size, pad=0.06).save(out / f"small-{size}.png")
    print(f"wrote the Windows icon and installer artwork to {out}")


def main() -> None:
    if sys.argv[1:2] == ["--msix"]:
        msix_assets(Path(sys.argv[2]))
        return
    if sys.argv[1:2] == ["--extension"]:
        extension_icons()
        return
    if sys.argv[1:2] == ["--windows"]:
        windows_assets(Path(sys.argv[2]))
        return
    if sys.argv[1:2] == ["--mac"]:
        mac_assets(Path(sys.argv[2]))
        return
    if sys.argv[1:2] == ["--window"]:
        tick(design.INK).save(ASSETS / "tick.png")
        tick(design.MUTED).save(ASSETS / "tick-off.png")
        chevron(design.FG_2).save(ASSETS / "chevron.png")
        print(f"wrote the PC window's marks to {ASSETS}")
        return
    OUT.mkdir(parents=True, exist_ok=True)
    draw(192, maskable=False).save(OUT / "icon-192.png")
    draw(512, maskable=False).save(OUT / "icon-512.png")
    draw(512, maskable=True).save(OUT / "maskable-512.png")
    draw(180, maskable=False).save(OUT / "apple-touch-icon.png")
    print(f"wrote icons to {OUT}")


if __name__ == "__main__":
    main()
