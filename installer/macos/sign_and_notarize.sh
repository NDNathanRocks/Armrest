#!/usr/bin/env bash
# Signs Armrest.app with a Developer ID, notarizes it with Apple, and makes the DMG people
# download (also signed, notarized and stapled, so it opens offline without a warning).
#
#   installer/macos/sign_and_notarize.sh installer/dist/universal/Armrest.app
#
# Credentials (environment; see installer/macos/credentials.example.env). Nothing is stored here:
#   MAC_SIGN_IDENTITY   "Developer ID Application: Your Name (TEAMID)" (in the login keychain)
#   MAC_NOTARY_PROFILE  a notarytool keychain profile, made once with:
#                       xcrun notarytool store-credentials armrest-notary \
#                         --apple-id you@example.com --team-id TEAMID --password <app-specific>
#   MAC_NOTARY_KEYCHAIN optional: the keychain that profile is in, when it is not the login one
#   SPARKLE_PRIVATE_KEY_FILE  optional: signs the DMG for the Sparkle appcast (sign_update)
set -euo pipefail

app="${1:?path to Armrest.app}"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
identity="${MAC_SIGN_IDENTITY:?set MAC_SIGN_IDENTITY to your Developer ID Application identity}"
profile="${MAC_NOTARY_PROFILE:?set MAC_NOTARY_PROFILE to a notarytool keychain profile}"
notary=(--keychain-profile "$profile")
if [[ -n "${MAC_NOTARY_KEYCHAIN:-}" ]]; then notary+=(--keychain "$MAC_NOTARY_KEYCHAIN"); fi
entitlements="$here/entitlements.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")"
dmg="$repo/installer/dist/Armrest-$version.dmg"

sign() {  # sign <path> [extra codesign args]: hardened runtime and a secure timestamp
  codesign --force --timestamp --options runtime --sign "$identity" "$@"
}

echo "== signing nested code, inside out"
# 1. every loose Mach-O (Python extensions, Qt plugins, dylibs) outside the frameworks
node_signed=""
while IFS= read -r -d '' file; do
  file -b "$file" | grep -q 'Mach-O' || continue
  case "$file" in
    */playwright/driver/node)
      sign --entitlements "$here/node.entitlements.plist" "$file"
      "$file" -e 1 || { echo "Playwright's Node does not start once signed: the TV browser would not work" >&2; exit 1; }
      node_signed=1 ;;
    *) sign "$file" ;;
  esac
done < <(find "$app/Contents" -type f \( -name '*.so' -o -name '*.dylib' -o -perm -u+x \) \
         -not -path '*/Sparkle.framework/*' -not -path '*/Contents/MacOS/Armrest' -print0)
[[ -n "$node_signed" ]] || { echo "Playwright's Node was not found in the app" >&2; exit 1; }
# 2. Sparkle, the way its documentation asks (XPC services and helpers first, then the framework)
sparkle="$app/Contents/Frameworks/Sparkle.framework"
if [[ -d "$sparkle" ]]; then
  for part in "Versions/B/XPCServices/Installer.xpc" "Versions/B/XPCServices/Downloader.xpc" \
              "Versions/B/Autoupdate" "Versions/B/Updater.app"; do
    [[ -e "$sparkle/$part" ]] && sign "$sparkle/$part"
  done
  sign "$sparkle"
fi
# 3. other bundled frameworks (Qt), then the app itself with its entitlements
while IFS= read -r -d '' fw; do sign "$fw"; done < <(
  find "$app/Contents/Frameworks" -maxdepth 1 -name '*.framework' -not -name 'Sparkle.framework' -print0)
sign --entitlements "$entitlements" "$app"
codesign --verify --deep --strict --verbose=2 "$app"

echo "== notarizing the app"
zip="$(mktemp -d)/Armrest.zip"
ditto -c -k --keepParent "$app" "$zip"
xcrun notarytool submit "$zip" "${notary[@]}" --wait
xcrun stapler staple "$app"
spctl --assess --type execute --verbose "$app"

echo "== the DMG"
stage="$(mktemp -d)"
ditto "$app" "$stage/Armrest.app"
ln -s /Applications "$stage/Applications"
rm -f "$dmg"
hdiutil create -volname "Armrest" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg"
sign "$dmg"
xcrun notarytool submit "$dmg" "${notary[@]}" --wait
xcrun stapler staple "$dmg"
spctl --assess --type open --context context:primary-signature --verbose "$dmg"

if [[ -n "${SPARKLE_PRIVATE_KEY_FILE:-}" ]]; then
  echo "== Sparkle signature for the appcast"
  version_line="$(grep -E '^SPARKLE_(VERSION|SHA256)=' "$here/build_mac.sh")"
  eval "$version_line"  # the same pinned Sparkle as the build
  tools="$repo/installer/build/sparkle-$SPARKLE_VERSION"
  if [[ ! -x "$tools/bin/sign_update" ]]; then
    mkdir -p "$tools"
    curl -fsSL -o "$tools/sparkle.tar.xz"       "https://github.com/sparkle-project/Sparkle/releases/download/$SPARKLE_VERSION/Sparkle-$SPARKLE_VERSION.tar.xz"
    echo "$SPARKLE_SHA256  $tools/sparkle.tar.xz" | shasum -a 256 -c -
    tar -xJf "$tools/sparkle.tar.xz" -C "$tools"
  fi
  # prints sparkle:edSignature="..." length="...": paste it into the appcast item
  "$tools/bin/sign_update" --ed-key-file "$SPARKLE_PRIVATE_KEY_FILE" "$dmg"
fi
echo "ready: $dmg"
