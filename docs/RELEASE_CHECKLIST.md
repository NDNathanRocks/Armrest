# Release checklist: 0.8.0 (Windows, Mac, browser extension)

What is built and tested is in the repo. Everything here needs the publisher: an account, a credential, a payment,
a store submission, or an outward-facing deploy.

## 1. Cloud relay (AWS)

- [ ] `cd infra && sam build && sam deploy` (us-east-2). Adds the free `keepalive` route the extension uses to stay
      awake; everything else is backward compatible. Older relays still work (the extension falls back to pings).
- [ ] Afterwards: `pytest -m aws` against the deployed relay, or pair a phone with each agent.

## 2. Phone app (Cloudflare Pages)

- [ ] `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_web.ps1`: ships the "Get the Armrest app"
      prompt, the updated privacy and get pages, and `appcast-mac.xml`.
- [ ] Fill in `docs/publisher.json` (your name, place, support email, date, governing law, store and download
      links), run `python scripts/legal_pages.py`, read the pages, set `reviewed` to `true` and run it again.
      `python scripts/legal_pages.py --release` must say "ready" before Armrest is announced. Until then the pages leave
      out what is blank and call themselves an early version.

## 3. Windows

- [ ] Upgrade test from the last published installer (`scripts/test_installer_upgrade.ps1`), then build:
      `installer\build.ps1`.
- [ ] Tag `vX.Y.Z` and publish the GitHub release with `Armrest-Setup.exe` and the portable zip, using
      `docs/RELEASE_NOTES_X.Y.Z.md`. Then set `windows_version` and `windows_size` in `docs/publisher.json`, run
      `python scripts/legal_pages.py` and deploy the phone app, so the download page names the new version. Deploy the relay first (it accepts the PC's new usage report fields; an
      older relay just ignores them).

## 4. Mac (Apple Developer Program, USD 99/year)

- [ ] Join the Apple Developer Program; create a **Developer ID Application** certificate; export it as .p12.
- [ ] Create an app-specific password for notarization (appleid.apple.com) and note the Team ID.
- [ ] Generate the Sparkle key pair once on a Mac (`Sparkle-2.10.1/bin/generate_keys`); back up the private key
      somewhere safe. Losing it means existing installs can never update again.
- [ ] Add the repository secrets listed in `.github/workflows/release-mac.yml` (or fill
      `installer/macos/credentials.example.env` locally, outside the repo).
- [ ] Run **Actions > Release - Mac**; download `Armrest-0.8.0.dmg`; check it opens on a clean Mac without warnings.
- [ ] Add the release's `<item>` to `web-remote/public/appcast-mac.xml` (signature from the job log) and deploy the
      phone app. Do this only after the DMG is on the GitHub release.
- [ ] Optional: a bundle identifier other than `app.armrest.mac` must be set before the first public build; it can
      never change afterwards (Keychain item, login item, Sparkle).

## 5. Browser extension stores

- [ ] Chrome Web Store developer account (one-time USD 5). Microsoft Partner Center account for Edge Add-ons (free).
- [ ] Build the store package with the production relay:
      `cd browser-extension && ARMREST_RELAY_WS_URL=wss://... npm run package` (CI's artifact uses a placeholder
      relay and is not for upload).
- [ ] Submit `armrest-extension-0.8.0.zip` to both stores with the text, screenshots (`docs/store/extension/`),
      permission justifications and privacy answers in `docs/EXTENSION_STORE_LISTING.md`. Expect extra review time for
      the `debugger` permission (required at install: Chrome refuses it as optional; the feature itself is off by
      default). An update that adds it disables the extension until the user accepts, so ship it in the first release.
- [ ] After approval: put the store links in `docs/publisher.json`, the README and the extension listing doc.
- [ ] Note: the Chrome Web Store gives the extension a fixed ID; nothing in the code depends on it.

## 6. Crash reports (optional)

- [ ] A Sentry project for the extension and the Mac app (or reuse the Windows one); set `ARMREST_CRASH_DSN` for the
      builds. Reports stay opt-in.

## 7. Before announcing

- [ ] Work through `docs/MANUAL_TEST_CHECKLIST.md` on an iPhone, an Android phone, a Mac and a Windows PC.
- [ ] Armrest is free on every agent. Look at the relay's usage: its monthly cap serves only a handful of homes.
