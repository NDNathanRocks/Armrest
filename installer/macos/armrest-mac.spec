# -*- mode: python ; coding: utf-8 -*-
# PyInstaller spec for Armrest.app (macOS menu-bar app). Built by installer/macos/build_mac.sh,
# once per architecture (arm64 and x86_64); scripts/merge_universal_app.py joins the two into one
# universal app. Like the Windows build, Playwright's driver is bundled but no browser: the app
# drives the Chrome or Edge already on the Mac over CDP.
import json
import os
import plistlib

from PyInstaller.utils.hooks import collect_all, collect_submodules

ROOT = os.path.abspath(os.path.join(SPECPATH, "..", ".."))
BUILD_INFO = os.path.join(ROOT, "installer", "build_info.json")  # written by build_mac.sh
with open(BUILD_INFO, encoding="utf-8") as f:
    INFO = json.load(f)
VERSION = INFO["version"]
ARCH = os.environ.get("ARMREST_ARCH") or None  # arm64 | x86_64 (the running Python's by default)

datas, binaries, hiddenimports = [], [], ["main"]
for package in ("faster_whisper", "ctranslate2", "playwright", "segno", "mss", "pyautogui"):
    d, b, h = collect_all(package)
    datas += d
    binaries += b
    hiddenimports += h
hiddenimports += collect_submodules("langgraph") + collect_submodules("uvicorn")
hiddenimports += ["websockets.asyncio.server", "qasync", "keyring.backends.macOS"]
hiddenimports += collect_submodules("macos")
hiddenimports += ["Quartz", "AppKit", "ApplicationServices", "ServiceManagement", "objc"]
hiddenimports += [
    f"sentry_sdk.integrations.{name}"
    for name in ("argv", "atexit", "dedupe", "excepthook", "logging", "modules", "stdlib", "threading")
]

web_dist = os.path.join(ROOT, "web-remote", "dist")
if os.path.isdir(web_dist):
    datas.append((web_dist, os.path.join("web-remote", "dist")))
datas.append((os.path.join(ROOT, "installer", "defaults.env"), "installer"))
datas.append((BUILD_INFO, "installer"))
datas.append((os.path.join(ROOT, "installer", "THIRD_PARTY_NOTICES.txt"), "installer"))  # Help shows it
# the window's typeface and tick marks (pc-daemon/look.py)
datas.append((os.path.join(ROOT, "pc-daemon", "assets"), os.path.join("pc-daemon", "assets")))

with open(os.path.join(SPECPATH, "Info.plist.in"), "rb") as f:
    info_plist = plistlib.load(f)
info_plist["CFBundleShortVersionString"] = VERSION
info_plist["CFBundleVersion"] = VERSION
info_plist["SUFeedURL"] = INFO.get("appcast_url", info_plist.get("SUFeedURL", ""))
info_plist["SUPublicEDKey"] = INFO.get("sparkle_public_key", info_plist.get("SUPublicEDKey", ""))

excludes = [
    "tkinter", "matplotlib", "IPython", "pytest",
    "PySide6.QtWebEngineCore", "PySide6.QtWebEngineWidgets", "PySide6.QtWebEngineQuick",
    "PySide6.Qt3DCore", "PySide6.Qt3DRender", "PySide6.Qt3DInput", "PySide6.Qt3DLogic",
    "PySide6.Qt3DAnimation", "PySide6.Qt3DExtras", "PySide6.QtQml", "PySide6.QtQuick",
    "PySide6.QtQuickWidgets", "PySide6.QtQuick3D", "PySide6.QtMultimedia",
    "PySide6.QtMultimediaWidgets", "PySide6.QtCharts", "PySide6.QtDataVisualization",
    "PySide6.QtPdf", "PySide6.QtPdfWidgets", "PySide6.QtSql", "PySide6.QtTest",
    "PySide6.QtBluetooth", "PySide6.QtNfc", "PySide6.QtPositioning", "PySide6.QtSensors",
    "PySide6.QtSerialPort", "PySide6.QtWebSockets", "PySide6.QtWebChannel",
    "PySide6.QtDesigner", "PySide6.QtHelp", "PySide6.QtLocation", "PySide6.QtRemoteObjects",
    "PySide6.QtScxml", "PySide6.QtSpatialAudio", "PySide6.QtStateMachine",
    "PySide6.QtTextToSpeech", "PySide6.QtVirtualKeyboard",
    "edge_tts",  # its terms do not cover a product we sell (build_info.allows_hobby_services)
    "pymsgbox", "mouseinfo",  # GPLv3 extras pyautogui imports optionally; unused
    "litellm", "transformers", "boto3", "botocore", "s3transfer", "openai", "anthropic",
    "tiktoken", "magika", "headroom", "langchain", "torch", "tensorflow", "jax",
    # the type checker, pulled in by pydantic's optional plugin for it
    "mypy", "mypyc", "ast_serialize", "librt", "pydantic.mypy", "pydantic.v1.mypy",
    # Windows-only
    "pycaw", "comtypes", "winrt",
]  # fmt: skip

a = Analysis(
    [os.path.join(ROOT, "pc-daemon", "app_entry.py")],
    pathex=[os.path.join(ROOT, "pc-daemon")],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=excludes,
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Armrest",
    console=False,
    target_arch=ARCH,
    codesign_identity=None,  # signed afterwards, inside out (sign_and_notarize.sh)
    entitlements_file=None,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="Armrest")
app = BUNDLE(
    coll,
    name="Armrest.app",
    icon=os.path.join(SPECPATH, "Armrest.icns"),
    bundle_identifier=info_plist["CFBundleIdentifier"],
    version=VERSION,
    info_plist=info_plist,
)
