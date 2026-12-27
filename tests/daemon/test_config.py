from __future__ import annotations

from pathlib import Path

import pytest

from config import Settings, init_dpi_awareness, load_settings
from control import settings_file


def test_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("CJ_CDP_PORT", "CJ_LAN_PORT", "CJ_STT_DEVICE"):
        monkeypatch.delenv(key, raising=False)
    s = Settings(_env_file=None)
    assert s.cdp_port == 9222
    assert s.lan_port == 8765
    assert s.stt_device == "auto"
    assert s.cdp_url == "http://127.0.0.1:9222"
    assert not s.lan_tls_enabled


def test_env_override_and_secret_masking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CJ_CDP_PORT", "9333")
    monkeypatch.setenv("CJ_GROQ_API_KEY", "gsk_secret")
    s = Settings(_env_file=None)
    assert s.cdp_port == 9333
    assert s.groq_api_key is not None
    assert "gsk_secret" not in repr(s)
    assert s.groq_api_key.get_secret_value() == "gsk_secret"


def test_old_cj_settings_still_work_and_armrest_wins(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for key in ("CJ_CDP_PORT", "ARMREST_CDP_PORT", "CJ_LAN_PORT", "ARMREST_LAN_PORT"):
        monkeypatch.delenv(key, raising=False)
    old = tmp_path / "config.env"
    old.write_text("CJ_CDP_PORT=9333\nCJ_SUBTITLE_LANG=fr\nARMREST_SUBTITLE_LANG=de\n", "utf-8")
    s = Settings(_env_file=old)  # type: ignore[call-arg]
    assert s.cdp_port == 9333  # a config.env from before the rename
    assert s.subtitle_lang == "de"
    monkeypatch.setenv("CJ_LAN_PORT", "9001")
    assert Settings(_env_file=None).lan_port == 9001  # type: ignore[call-arg]
    monkeypatch.setenv("ARMREST_LAN_PORT", "9002")
    assert Settings(_env_file=None).lan_port == 9002  # type: ignore[call-arg]
    monkeypatch.setenv("ARMREST_CDP_PORT", "9444")
    assert Settings(_env_file=old).cdp_port == 9444  # type: ignore[call-arg]


def test_tls_requires_both_files(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CJ_LAN_TLS_CERT", "cert.pem")
    assert not Settings(_env_file=None).lan_tls_enabled
    monkeypatch.setenv("CJ_LAN_TLS_KEY", "key.pem")
    assert Settings(_env_file=None).lan_tls_enabled


def test_invalid_stt_device_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CJ_STT_DEVICE", "tpu")
    with pytest.raises(ValueError):
        Settings(_env_file=None)


def test_dpi_init_returns_bool() -> None:
    assert isinstance(init_dpi_awareness(), bool)


def test_qr_codes_never_point_at_the_retired_vercel_site() -> None:
    from brand import SITE_URL, qr_base_url

    assert SITE_URL == "https://armrest-app.pages.dev"
    assert qr_base_url("https://couch-jarvis-remote.vercel.app") == SITE_URL
    assert qr_base_url("https://couch-jarvis-remote.vercel.app/") == SITE_URL
    assert qr_base_url("https://couch-jarvis.vercel.app") == SITE_URL
    assert qr_base_url(SITE_URL) == SITE_URL
    assert qr_base_url("https://my.own.host") == "https://my.own.host"  # untouched
    assert qr_base_url("http://localhost:5173") == "http://localhost:5173"


@pytest.mark.parametrize(
    "line", ["ARMREST_RELAY_WS_URL=wss://live/prod", "CJ_RELAY_WS_URL=wss://live/prod"]
)
def test_test_daemons_never_reach_the_live_relay(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, line: str
) -> None:
    """The e2e daemons blank the relay in their environment (e2e_support.daemon_env): that must win
    over a developer's config.env, or every test run registers fake homes on the production relay."""
    from e2e_support import daemon_env

    config = tmp_path / "config.env"
    config.write_text(line + "\n", "utf-8")
    for key, value in daemon_env(tmp_path / "room.json").items():
        if "RELAY" in key:
            monkeypatch.setenv(key, value)
    assert not Settings(_env_file=config).relay_ws_url  # type: ignore[call-arg]


def test_a_wrong_value_in_the_settings_file_falls_back_instead_of_stopping_the_app(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for key in ("CJ_LAN_PORT", "ARMREST_LAN_PORT", "CJ_STT_DEVICE", "ARMREST_STT_DEVICE"):
        monkeypatch.delenv(key, raising=False)
    file = tmp_path / "config.env"
    file.write_text(
        "ARMREST_LAN_PORT=abc\nARMREST_STT_DEVICE=tpu\nARMREST_SUBTITLE_LANG=fr\n", "utf-8"
    )
    settings, problems = load_settings((file,))
    assert settings.lan_port == 8765 and settings.stt_device == "auto"
    assert settings.subtitle_lang == "fr"  # everything else still counts
    assert sorted(problems) == ["ARMREST_LAN_PORT", "ARMREST_STT_DEVICE"]
    assert load_settings((tmp_path / "none.env",))[1] == []


def test_a_mistyped_privacy_choice_takes_the_careful_side(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    names = ("REMOTE_INPUT", "SHARE_USAGE", "UPDATE_CHECK", "CRASH_REPORTS", "ROUTER_PROVIDER")
    for name in names:
        monkeypatch.delenv(f"CJ_{name}", raising=False)
        monkeypatch.delenv(f"ARMREST_{name}", raising=False)
    file = tmp_path / "config.env"
    file.write_text("".join(f"ARMREST_{name}=flase\n" for name in names), "utf-8")
    settings, problems = load_settings((file,))
    assert not settings.remote_input and not settings.share_usage
    assert not settings.update_check and not settings.crash_reports
    assert settings.router_provider == "ollama"  # commands stay on this PC
    assert problems == sorted(f"ARMREST_{name}" for name in names)


@pytest.mark.parametrize("encoding", ["utf-16", "utf-8-sig", "cp1252"])
def test_a_config_saved_in_another_encoding_is_read(tmp_path: Path, encoding: str) -> None:
    """PowerShell and older editors write these; the app could not start."""
    path = tmp_path / "config.env"
    path.write_bytes("ARMREST_SUBTITLE_LANG=fr\r\n# caf\u00e9\r\n".encode(encoding))
    assert settings_file.read_values(path)["ARMREST_SUBTITLE_LANG"] == "fr"
    settings, problems = load_settings((path,))
    assert settings.subtitle_lang == "fr" and problems == []
    assert path.read_text(encoding="utf-8") == "ARMREST_SUBTITLE_LANG=fr\n# caf\u00e9\n"
