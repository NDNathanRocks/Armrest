"""Publish the legal texts as pages of the phone app's website (the Store needs a privacy URL).

    python scripts/legal_pages.py           # write the pages into web-remote/public/
    python scripts/legal_pages.py --check   # exit 1 if one is out of date (not licenses.html)
    python scripts/legal_pages.py --release # exit 1 while the publisher's details are missing

Pages: privacy, terms, support (from docs/), get (docs/site/get.html, already HTML; its own look and
script are web-remote/public/site/) and licenses (from the installed web packages).

docs/PRIVACY.md and docs/TERMS.md are the source; this turns the small Markdown subset they use
(headings, paragraphs, lists, tables, quotes, bold, code, links) into pages in the app's own look
(page.css, and page.js for the theme chosen in the app). Who publishes Armrest is in
docs/publisher.json: {{email}} in a text is replaced, {{name|somebody}} has something to say while
it is blank, and <!-- if email --> ... <!-- else --> ... <!-- end --> is there only once it is not.
"""

from __future__ import annotations

import html
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "web-remote" / "public"
PAGES = {
    "privacy.html": ROOT / "docs" / "PRIVACY.md",
    "terms.html": ROOT / "docs" / "TERMS.md",
    "get.html": ROOT / "docs" / "site" / "get.html",
    "support.html": ROOT / "docs" / "SUPPORT.md",
}

NAV = {"get.html": "Get Armrest", "support.html": "Support", "": "Open the remote"}
FOOT = {
    "privacy.html": "Privacy",
    "terms.html": "Terms",
    "licenses.html": "Licences",
}
SITE = "https://armrest-app.pages.dev"  # pc-daemon/brand.py SITE_URL
TAGLINE = "Turn any phone into the remote for the computer on your TV. Free, with no account."
SOURCE = ROOT / "shared" / "design" / "tokens.json"
FONT = "familjen-grotesk-latin.woff2"
PUBLISHER = ROOT / "docs" / "publisher.json"
STORES = ("microsoft_store", "chrome_store", "edge_store")
LINKS = ("windows_download", *STORES, "mac_download")

NOTE = "/* Written by scripts/legal_pages.py: edit that. */\n"

LAYOUT = """
* { box-sizing: border-box; }
body { margin: 0; background: radial-gradient(60rem 26rem at 50% -14rem, var(--lamp), transparent)
       no-repeat var(--canvas); color: var(--fg); font-family: var(--font); font-size: 1rem;
       line-height: 1.6; -webkit-text-size-adjust: 100%; }
header, main, footer { max-width: 46rem; margin: 0 auto; padding-inline: 1rem; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 0 1.25rem; padding-top: 1rem; }
header a { display: inline-flex; align-items: center; min-height: 2.75rem; color: var(--muted);
           font-size: .875rem; font-weight: 600; text-decoration: none; }
header a[aria-current] { color: var(--fg); box-shadow: inset 0 -2px var(--accent); }
header .home { gap: .625rem; margin-right: auto; color: var(--fg); font-size: 1.125rem; }
.home img { width: 1.75rem; height: 1.75rem; border-radius: .5rem; }
footer { display: flex; flex-wrap: wrap; gap: 0 1.5rem; padding-block: 1rem 2.5rem;
         border-top: 1px solid var(--line); }
footer a { display: inline-flex; align-items: center; min-height: 2.75rem; color: var(--muted);
           font-size: .875rem; text-decoration: none; }
footer a[aria-current] { color: var(--fg); }
header a:hover, footer a:hover { color: var(--fg); }
nav { display: flex; flex-wrap: wrap; gap: 0 1.25rem; }
main { padding-block: 1.5rem 4rem; }
h1 { margin: 1rem 0; font-size: 1.75rem; line-height: 1.2; }
h2 { margin: 2.25rem 0 .5rem; font-size: 1.125rem; line-height: 1.4; }
h1, h2, strong { font-weight: 650; text-wrap: balance; }
p { margin: .75rem 0; text-wrap: pretty; } ul { margin: .75rem 0; padding-left: 1.25rem; }
li { margin: .5rem 0; } li::marker { color: var(--accent); }
main a { color: var(--accent); font-weight: 600; text-underline-offset: 2px; }
a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: .25rem; }
code { font-size: .9em; overflow-wrap: anywhere; }
blockquote { margin: 1rem 0; padding: .75rem 1rem; border-radius: 1rem; background: var(--surface);
             color: var(--muted); font-size: .875rem; }
.table { overflow-x: auto; margin: 1rem 0; }
table { border-collapse: collapse; width: 100%; font-size: .875rem; }
th, td { padding: .625rem .75rem .625rem 0; text-align: left; vertical-align: top;
         border-bottom: 1px solid var(--line); }
th[scope="row"] { font-weight: inherit; }
"""

SCRIPT = """// The theme chosen in the app (see its utils/theme.ts), before the page is drawn.
(() => {
  let chosen = null;
  try {
    chosen = localStorage.getItem("cj.theme");
  } catch {
    /* blocked storage */
  }
  if (chosen === "system") {
    chosen = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.dataset.theme = chosen || "dark";
})();
"""


def style() -> str:
    """The app's own colours, in every theme, and its typeface."""
    sys.path.insert(0, str(ROOT / "scripts"))
    from export_tokens import themes

    tokens = json.loads(SOURCE.read_text(encoding="utf-8"))
    used = ("canvas", "surface", "key", "key-2", "fg", "fg-2", "muted", "line", "accent", "ink")
    used += ("lamp", "shadow-key", "shadow-card")
    out = [NOTE]
    for name, colors in themes(tokens).items():
        where = ":root" if name == "dark" else f'[data-theme="{name}"]'
        names = " ".join(f"--{token}: {colors[token]};" for token in used)
        out.append(f"{where} {{ color-scheme: {colors['scheme']}; {names} }}\n")
    kind = tokens["type"]
    names_of = (kind["family"], *kind["fallback"])
    family = ", ".join(f'"{f}"' if " " in f else f for f in names_of)
    out.append(
        f'@font-face {{ font-family: "{kind["family"]}"; font-weight: 400 700; font-display: swap;'
        ' src: url("/fonts/familjen-grotesk-latin.woff2") format("woff2"); }\n'
        f":root {{ --font: {family}; }}\n"
    )
    return "".join(out) + LAYOUT.lstrip("\n")


def details() -> dict[str, str]:
    """What docs/publisher.json says; what is blank is not in it."""
    raw = json.loads(PUBLISHER.read_text(encoding="utf-8"))
    found = {k: v.strip() for k, v in raw.items() if isinstance(v, str) and k != "about"}
    return {k: v for k, v in found.items() if v} | ({"reviewed": "yes"} if raw["reviewed"] else {})


def missing() -> list[str]:
    """Why these pages are not ready for customers."""
    raw = json.loads(PUBLISHER.read_text(encoding="utf-8"))
    have = details()
    out = [f"{k} is blank" for k, v in raw.items() if v == ""]
    if "email" in have and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", have["email"]):
        out.append("email is not an address")
    out += [
        f"{k} is not an https link"
        for k in LINKS
        if not have.get(k, "https://").startswith("https://")
    ]
    return out + ([] if raw["reviewed"] is True else ["reviewed is not true: read the pages first"])


def fill(text: str, have: dict[str, str]) -> str:
    """The text for these details: parts that need one that is blank are left out."""

    def part(m: re.Match[str]) -> str:
        names = m["names"].split()
        wanted = not any(n in have for n in names) if m["not"] else all(n in have for n in names)
        return m["then"] if wanted else m["other"] or ""

    text = re.sub(
        r"<!-- if (?P<not>not )?(?P<names>[a-z_ ]+?) -->\n(?P<then>.*?)"
        r"(?:<!-- else -->\n(?P<other>.*?))?<!-- end -->\n",
        part,
        text,
        flags=re.DOTALL,
    )
    return re.sub(
        r"\{\{(\w+)(?:\|([^}]*))?\}\}",
        lambda m: have[m[1]] if m[2] is None else have.get(m[1], m[2]),
        text,
    )


def inline(text: str) -> str:
    out = html.escape(text, quote=False)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    return re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", r'<a href="\2">\1</a>', out)


def to_html(markdown: str) -> tuple[str, str]:
    """(title, body html) for the Markdown subset the legal texts use."""
    lines = markdown.splitlines()
    body: list[str] = []
    title = "Armrest"
    i = 0
    while i < len(lines):
        line = lines[i].rstrip()
        if not line:
            i += 1
            continue
        if line.startswith("# "):
            title = line[2:].strip()
            body.append(f"<h1>{inline(title)}</h1>")
            i += 1
        elif line.startswith("## "):
            body.append(f"<h2>{inline(line[3:].strip())}</h2>")
            i += 1
        elif line.startswith(">"):
            quote = []
            while i < len(lines) and lines[i].startswith(">"):
                quote.append(lines[i].lstrip("> ").strip())
                i += 1
            body.append(f"<blockquote>{inline(' '.join(quote))}</blockquote>")
        elif line.startswith("- "):
            items: list[str] = []
            while i < len(lines) and (lines[i].startswith("- ") or lines[i].startswith("  ")):
                if lines[i].startswith("- "):
                    items.append(lines[i][2:].strip())
                elif items:
                    items[-1] += " " + lines[i].strip()
                i += 1
            body.append("<ul>" + "".join(f"<li>{inline(t)}</li>" for t in items) + "</ul>")
        elif line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                    rows.append(cells)
                i += 1
            head, *rest = rows
            table = "<tr>" + "".join(f'<th scope="col">{inline(c)}</th>' for c in head) + "</tr>"
            table += "".join(
                f'<tr><th scope="row">{inline(row[0])}</th>'
                + "".join(f"<td>{inline(c)}</td>" for c in row[1:])
                + "</tr>"
                for row in rest
            )
            body.append(f'<div class="table"><table>{table}</table></div>')
        else:
            para = []
            while (
                i < len(lines)
                and lines[i].strip()
                and not lines[i].startswith(("#", "-", "|", ">"))
            ):
                para.append(lines[i].strip())
                i += 1
            body.append(f"<p>{inline(' '.join(para))}</p>")
    return title, "\n".join(body)


def page(name: str, title: str, body: str) -> str:
    def links(of: dict[str, str]) -> str:
        here = ' aria-current="page"'
        return "".join(
            f'<a href="/{file}"{here if file == name else ""}>{label}</a>'
            for file, label in of.items()
        )

    home = name == "get.html"
    about = TAGLINE if home else f"Armrest: {title}"
    extra = (
        f'<meta property="og:title" content="{html.escape(title)}">\n'
        f'<meta property="og:description" content="{TAGLINE}">\n'
        f'<meta property="og:image" content="{SITE}/site/share.png">\n'
        f'<meta property="og:url" content="{SITE}/get.html">\n'
        '<meta name="twitter:card" content="summary_large_image">\n'
        '<link rel="stylesheet" href="/site/get.css">\n<script src="/site/get.js"></script>\n'
        if home
        else ""
    )
    return (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f'<meta name="description" content="{html.escape(about)}">\n'
        '<link rel="icon" type="image/png" href="/icons/icon-192.png">\n'
        f"<title>{html.escape(title)}</title>\n"
        '<script src="/page.js"></script>\n<link rel="stylesheet" href="/page.css">\n'
        f'{extra}</head>\n<body>\n<header><a class="home" href="/get.html">'
        '<img src="/icons/icon-192.png" alt="" width="28" height="28">Armrest</a>'
        f"<nav>{links(NAV)}</nav></header>\n<main>\n{body}\n</main>\n"
        f'<footer>{links(FOOT)}<a href="https://github.com/NDNathanRocks/Armrest">GitHub</a>'
        "</footer>\n</body>\n</html>\n"
    )


def rendered(src: Path, have: dict[str, str]) -> tuple[str, str]:
    """(title, body html) of one source, Markdown or HTML, for these details."""
    text = fill(src.read_text(encoding="utf-8"), have)
    if src.suffix == ".html":
        return "Armrest: your phone is the remote for the computer on your TV", text.strip()
    return to_html(text)


def legal_pages() -> dict[str, str]:
    have = details()
    return {name: page(name, *rendered(src, have)) for name, src in PAGES.items()} | {
        "page.css": style(),
        "page.js": SCRIPT,
    }


def licences_page() -> str:
    sys.path.insert(0, str(ROOT / "scripts"))
    from licenses import web_packages

    rows = "".join(
        f"<tr><td>{html.escape(name)}</td><td>{html.escape(version)}</td>"
        f"<td>{html.escape(licence)}</td></tr>"
        for name, (version, licence) in web_packages().items()
    )
    body = (
        "<h1>Third-party licences</h1>\n<p>The phone app is built with these open-source packages, "
        "used under their licences. The PC app lists its own in THIRD_PARTY_NOTICES.txt, "
        "also shown in the Armrest window under Help. The typeface is Familjen Grotesk, under the "
        '<a href="https://openfontlicense.org">SIL Open Font License 1.1</a>.</p>\n'
        f'<div class="table"><table><tr><th>Package</th><th>Version</th><th>Licence</th></tr>{rows}'
        "</table></div>"
    )
    return page("licenses.html", "Third-party licences", body)


def main(argv: list[str]) -> int:
    if "--release" in argv:
        gaps = missing()
        print(
            "\n".join(["not ready (docs/publisher.json):", *gaps]) if gaps else "legal pages: ready"
        )
        return 1 if gaps else 0
    pages = legal_pages()
    if "--check" in argv:
        stale = [
            n
            for n, text in pages.items()
            if not (PUBLIC / n).is_file() or (PUBLIC / n).read_text(encoding="utf-8") != text
        ]
        if stale:
            print(f"out of date: {', '.join(stale)} (run python scripts/legal_pages.py)")
            return 1
        if "reviewed" not in details():
            print("legal pages: up to date, not ready to publish (--release says why)")
            return 0
        print("legal pages: up to date")
        return 0
    pages["licenses.html"] = licences_page()
    for name, text in pages.items():
        (PUBLIC / name).write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote web-remote/public/{name}")
    (PUBLIC / "fonts").mkdir(exist_ok=True)
    shutil.copyfile(SOURCE.parent / "fonts" / FONT, PUBLIC / "fonts" / FONT)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
