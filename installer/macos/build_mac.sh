#!/usr/bin/env bash
# Builds Armrest.app for one architecture (run on that architecture's Mac or CI runner):
#   1. the phone app (web-remote/dist), so the Mac also serves it on the LAN
#   2. installer/defaults.env (public endpoints only, never secrets) and build_info.json
#   3. PyInstaller -> installer/dist/<arch>/Armrest.app (LSUIElement menu-bar app)
#   4. Sparkle.framework (pinned version, checksum-verified) into Contents/Frameworks
#
# Then, with both architectures built:
#   python3 scripts/merge_universal_app.py installer/dist/arm64/Armrest.app \
#       installer/dist/x86_64/Armrest.app installer/dist/universal/Armrest.app
#   installer/macos/sign_and_notarize.sh installer/dist/universal/Armrest.app
#
# Settings (environment, else the repo's .env): ARMREST_RELAY_WS_URL, ARMREST_PWA_BASE_URL,
# ARMREST_CRASH_DSN, SPARKLE_PUBLIC_KEY (from Sparkle's generate_keys), ARMREST_APPCAST_URL.
set -euo pipefail

SPARKLE_VERSION="2.10.1"
SPARKLE_SHA256="1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27"

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arch="${ARMREST_ARCH:-$(uname -m)}"
python="${PYTHON:-$repo/.venv/bin/python}"

setting() {  # setting NAME -> $ARMREST_NAME, $CJ_NAME, or the line in .env
  local name="$1" value=""
  value="$(printenv "ARMREST_$name" || printenv "CJ_$name" || true)"
  if [[ -z "$value" && -f "$repo/.env" ]]; then
    value="$(grep -E "^(ARMREST|CJ)_${name}=" "$repo/.env" | head -1 | cut -d= -f2- | tr -d "\"'" || true)"
  fi
  printf '%s' "$value"
}

version="$(sed -nE 's/^__version__ = "([0-9]+\.[0-9]+\.[0-9]+)"/\1/p' "$repo/pc-daemon/version.py")"
relay="$(setting RELAY_WS_URL)"
pwa="$(setting PWA_BASE_URL)"; pwa="${pwa:-https://armrest-app.pages.dev}"
dsn="$(setting CRASH_DSN)"
appcast="$(setting APPCAST_URL)"; appcast="${appcast:-$pwa/appcast-mac.xml}"
sparkle_key="${SPARKLE_PUBLIC_KEY:-REPLACE_WITH_SPARKLE_PUBLIC_ED_KEY}"
[[ "$relay" == wss://* ]] || { echo "ARMREST_RELAY_WS_URL=wss://... is required" >&2; exit 1; }

echo "== Armrest $version for $arch"

echo "== phone app"
if [[ "${SKIP_WEB:-}" != "1" ]]; then
  (cd "$repo/web-remote" && npm ci && npm run build)
fi

echo "== third-party notices (stops on a licence we may not ship)"
"$python" "$repo/scripts/licenses.py" --write "$repo/installer/THIRD_PARTY_NOTICES.txt"

echo "== defaults.env and build_info.json"
cat > "$repo/installer/defaults.env" <<EOF
ARMREST_RELAY_WS_URL=$relay
ARMREST_PWA_BASE_URL=$pwa
ARMREST_CRASH_DSN=$dsn
EOF
"$python" - "$repo/installer/build_info.json" "$version" "$appcast" "$sparkle_key" "$dsn" <<'EOF'
import json, sys
path, version, appcast, key, dsn = sys.argv[1:]
json.dump({"channel": "direct", "version": version, "platform": "mac", "appcast_url": appcast,
           "sparkle_public_key": key, "crash_dsn": dsn}, open(path, "w"), indent=2)
EOF
"$python" "$repo/scripts/make_icons.py" --mac "$here"  # the iconset and the menu-bar template
iconutil -c icns "$here/Armrest.iconset" -o "$here/Armrest.icns"

echo "== PyInstaller"
out="$repo/installer/dist/$arch"
rm -rf "$out" "$repo/installer/build/mac-$arch"
ARMREST_ARCH="$arch" "$python" -m PyInstaller --noconfirm --clean \
  --distpath "$out" --workpath "$repo/installer/build/mac-$arch" "$here/armrest-mac.spec"
app="$out/Armrest.app"

echo "== Sparkle $SPARKLE_VERSION"
cache="$repo/installer/build/sparkle-$SPARKLE_VERSION"
if [[ ! -d "$cache/Sparkle.framework" ]]; then
  mkdir -p "$cache"
  curl -fsSL -o "$cache/sparkle.tar.xz" \
    "https://github.com/sparkle-project/Sparkle/releases/download/$SPARKLE_VERSION/Sparkle-$SPARKLE_VERSION.tar.xz"
  echo "$SPARKLE_SHA256  $cache/sparkle.tar.xz" | shasum -a 256 -c -
  tar -xJf "$cache/sparkle.tar.xz" -C "$cache"
fi
mkdir -p "$app/Contents/Frameworks"
ditto "$cache/Sparkle.framework" "$app/Contents/Frameworks/Sparkle.framework"

echo "== secrets check"
if grep -rIl --exclude='*.pyc' -e 'room_secret"' -e 'pc_key"' "$app/Contents/Resources/installer" 2>/dev/null; then
  echo "a room secret or PC key is bundled: refusing to ship it" >&2; exit 1
fi

echo "built $app"
