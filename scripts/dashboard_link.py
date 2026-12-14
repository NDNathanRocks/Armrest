"""Make the sign-in link for the owner's stats dashboard, and a QR code of it for a phone.

    python scripts/dashboard_link.py [--env prod|staging]

The link is https://armrest-stats.pages.dev/#u=<stats address>&k=<stats key>. Opening it once
stores the key in that browser and removes it from the address bar (dashboard/index.html). The
part after "#" is never sent to any server. It is a password: the link and the QR (written to
%USERPROFILE%\\.armrest, never to the repo) are printed nowhere else; delete the QR once scanned.
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
from urllib.parse import urlencode

SITE = "https://armrest-stats.pages.dev/"
PRIVATE = Path.home() / ".armrest"
STACKS = {"prod": "couch-jarvis", "staging": "couch-jarvis-staging"}
TOKENS = {"prod": "stats-token.txt", "staging": "stats-token-staging.txt"}


def stats_url(stack: str) -> str:
    aws = Path.home() / "AppData/Local/Programs/Amazon/AWSCLIV2/aws.exe"
    out = subprocess.run(  # noqa: S603
        [
            str(aws) if aws.exists() else "aws",
            "cloudformation",
            "describe-stacks",
            "--stack-name",
            stack,
            "--region",
            "us-east-2",
            "--query",
            "Stacks[0].Outputs",
            "--output",
            "json",
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    for o in json.loads(out):
        if o["OutputKey"] == "StatsUrl":
            return str(o["OutputValue"])
    raise SystemExit(f"{stack} has no StatsUrl output (deploy it with a StatsToken)")


def link(url: str, token: str) -> str:
    return SITE + "#" + urlencode({"u": url, "k": token})


def main() -> None:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--env", choices=sorted(STACKS), default="prod")
    args = p.parse_args()
    token = (PRIVATE / TOKENS[args.env]).read_text(encoding="utf-8").strip()
    url = link(stats_url(STACKS[args.env]), token)
    import segno

    qr = PRIVATE / f"dashboard-signin-{args.env}.png"
    segno.make(url, error="m").save(str(qr), scale=8, border=3)
    (PRIVATE / f"dashboard-signin-{args.env}.txt").write_text(url + "\n", encoding="utf-8")
    print(f"Sign-in QR: {qr}\nSign-in link (a password, keep it private): {qr.with_suffix('.txt')}")


if __name__ == "__main__":
    main()
