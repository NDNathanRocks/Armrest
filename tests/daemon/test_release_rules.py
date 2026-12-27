"""plan.md section 12: the release rules every agent must keep (version source, in-place updates,
user data never touched by an update)."""

from __future__ import annotations

import importlib.util
import json
import plistlib
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ISS = (ROOT / "installer" / "Armrest.iss").read_text(encoding="utf-8")
BUILD = (ROOT / "installer" / "build.ps1").read_text(encoding="utf-8")
VERSION_PY = (ROOT / "pc-daemon" / "version.py").read_text(encoding="utf-8")

# Frozen forever: this id is how Windows and every later installer recognise an existing install.
APP_ID = "7B1E3C52-5A9D-4B5E-9C1A-2F4D8E6A0C31"


def test_the_version_is_a_plain_semver_in_one_place() -> None:
    match = re.search(r'__version__ = "(\d+\.\d+\.\d+)"', VERSION_PY)
    assert match, "pc-daemon/version.py must hold __version__ = 'X.Y.Z'"
    package = json.loads((ROOT / "web-remote" / "package.json").read_text(encoding="utf-8"))
    assert package["version"] == match[1], "package.json and version.py must agree"


def test_the_build_takes_its_version_from_that_one_place() -> None:
    assert (
        "pc-daemon\\version.py" in BUILD and "[string]$Version," in BUILD
    )  # no hard-coded default


def test_the_installer_id_never_changes() -> None:
    assert f"AppId={{{{{APP_ID}}}" in ISS
    assert f"{{{APP_ID}}}_is1" in ISS  # the update check reads the same id back from the registry


def test_the_installer_detects_and_updates_an_existing_install() -> None:
    for needed in (
        "InstalledVersion",
        "CompareVersions",
        "PreviousVersion",
        "is installed. This will update it",
    ):
        assert needed in ISS, needed
    assert "UsePreviousAppDir=no" not in ISS and "DisableDirPage=no" not in ISS
    assert "newer" in ISS  # a downgrade asks first


def test_an_update_keeps_the_users_settings_and_stops_the_running_app() -> None:
    assert "ShouldSkipPage" in ISS and "KeyPage.ID" in ISS  # the key page is not re-asked
    assert "taskkill.exe" in ISS and "StopApp" in ISS  # Setup cannot close a windowless app
    # never the process tree: the user's browser (and a Setup opened from it) can be the app's child
    assert not re.search(r"taskkill.*/t\b|/f /t", ISS)
    assert "WantsStartup" in ISS  # "start at sign-in", turned off in the app, stays off
    assert "RelaunchAfterSilentUpdate" in ISS  # a silent update starts the app again


def test_whoever_cancels_an_update_keeps_a_running_app() -> None:
    begin = ISS[ISS.index("function InitializeSetup") : ISS.index("procedure CurUninstallStep")]
    prepare = ISS[ISS.index("function PrepareToInstall") : ISS.index("function InitializeSetup")]
    assert "StopApp" not in begin and "StopApp;" in prepare


def test_scripts_wait_for_a_program_and_not_for_what_it_leaves_running() -> None:
    """Start-Process -Wait also waits for the Ollama app and the TV browser."""
    for name in ("setup_brain.ps1", "start_daemon.ps1"):
        code = (ROOT / "scripts" / name).read_text(encoding="utf-8")
        lines = [line for line in code.splitlines() if not line.lstrip().startswith("#")]
        assert not re.search(r" -Wait\b", "\n".join(lines)), name
        assert ".WaitForExit()" in code, name


def test_every_copy_has_the_offline_ai_script_and_the_notices() -> None:
    assert "scripts\\setup_brain.ps1') -Destination $app" in BUILD
    assert BUILD.index("setup_brain.ps1') -Destination $app") < BUILD.index("CreateFromDirectory")
    mac = ROOT / "installer" / "macos"
    assert "licenses.py" in (mac / "build_mac.sh").read_text(encoding="utf-8")
    assert "THIRD_PARTY_NOTICES.txt" in (mac / "armrest-mac.spec").read_text(encoding="utf-8")


def test_the_mac_browser_driver_may_run_its_compiled_code() -> None:
    mac = ROOT / "installer" / "macos"
    allowed = plistlib.loads((mac / "node.entitlements.plist").read_bytes())
    assert allowed["com.apple.security.cs.allow-jit"] is True
    sign = (mac / "sign_and_notarize.sh").read_text(encoding="utf-8")
    assert 'sign --entitlements "$here/node.entitlements.plist" "$file"' in sign


@pytest.mark.parametrize(
    ("licence", "fine"),
    [("GNU General Public License v3", False), ("GNU Affero General Public License", False)]
    + [("GNU Lesser General Public License v3 (LGPLv3)", True), ("MIT License", True)],
)
def test_licences_spelled_out_are_recognised(licence: str, fine: bool) -> None:
    spec = importlib.util.spec_from_file_location("licenses", ROOT / "scripts" / "licenses.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.allowed(licence) is fine


def test_unticking_the_sign_in_start_in_an_update_takes_it_away() -> None:
    body = ISS[ISS.index("procedure CurStepChanged") : ISS.index("function EdgeInstalled")]
    assert "StartupShown and not WizardIsTaskSelected('startup')" in body
    assert "RegDeleteValue(HKCU, RunKey, '{#AppName}')" in body


def test_only_the_uninstaller_can_delete_user_data_and_it_asks_first() -> None:
    deletes = [m.start() for m in re.finditer(r"DelTree\(", ISS)]
    assert deletes, "uninstall should still be able to remove user data when asked"
    uninstall = ISS.index("procedure CurUninstallStepChanged")
    assert all(pos > uninstall for pos in deletes), (
        "DelTree outside the uninstaller would wipe data on update"
    )
    assert "Also delete your {#AppName} settings" in ISS and "MB_DEFBUTTON2" in ISS  # default is No
    assert "[UninstallDelete]" not in ISS
    # An update may only remove old shortcuts (the 0.x name), the pre-0.5.0 exe and the program's own
    # library folder, never files or folders of the user.
    assert '#define OldExe "CouchJarvis.exe"' in ISS
    if "[InstallDelete]" in ISS:
        section = ISS.split("[InstallDelete]", 1)[1].split("\n[", 1)[0]
        entries = [ln for ln in section.splitlines() if ln.strip() and not ln.startswith(";")]
        assert entries
        for entry in entries:
            if entry.strip() in (
                'Type: files; Name: "{app}\\{#OldExe}"',
                'Type: filesandordirs; Name: "{app}\\_internal"',
            ):
                continue
            assert re.fullmatch(
                r'Type: files; Name: "\{(autoprograms|autodesktop)\}\\[^"*?\\]+\.lnk"',
                entry.strip(),
            ), entry


def test_an_update_leaves_no_library_of_the_older_version() -> None:
    """Over 0.6.0, its _uuid_utils.cp312-win_amd64.pyd stayed beside the new _uuid_utils.pyd. Python
    took the old one, and every command failed with "Something went wrong on the PC"."""
    section = ISS.split("[InstallDelete]", 1)[1].split("\n[", 1)[0]
    assert 'Type: filesandordirs; Name: "{app}\\_internal"' in section


def test_the_installer_never_writes_the_room_identity() -> None:
    assert "room.json" not in ISS.replace("{app}", "")


def test_every_prompt_can_be_answered_by_a_silent_install_or_uninstall() -> None:
    """A plain MsgBox ignores /SUPPRESSMSGBOXES, so a silent (scripted, winget) run would wait forever."""
    assert not re.search(r"(?<![A-Za-z])MsgBox\(", ISS), (
        "use SuppressibleMsgBox with a safe default"
    )


def test_the_phone_site_sends_its_security_headers() -> None:
    """Cloudflare Pages serves public/_headers: the pairing link holds a secret (no-referrer), and
    the page may only talk to itself and the relay."""
    from pathlib import Path

    web = Path(__file__).resolve().parents[2] / "web-remote"
    headers = (web / "public" / "_headers").read_text(encoding="utf-8")
    for line in (
        "Referrer-Policy: no-referrer",
        "X-Frame-Options: DENY",
        # camera: the in-app scanner pairs an iPhone home-screen app (plan 15G)
        "Permissions-Policy: microphone=(self), camera=(self), geolocation=()",
        "connect-src 'self' wss://*.execute-api.us-east-2.amazonaws.com;",
        "script-src 'self';",
        "frame-ancestors 'none'",
    ):
        assert line in headers
    assert "/*  /index.html  200" in (web / "public" / "_redirects").read_text(encoding="utf-8")
    assert not (web / "vercel.json").exists()  # one host only
