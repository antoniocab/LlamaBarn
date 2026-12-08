from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pytest

from app.config import DEFAULT_DATA_DIR, Settings
from app.ollama_client import parse_parameter_value, parse_parameters, parse_time


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("4096", 4096),
        ("-1", -1),
        ("0.7", 0.7),
        ("1e-05", 1e-05),
        ("true", True),
        ("false", False),
        ('"<|im_end|>"', "<|im_end|>"),
        ('"tab\\there"', "tab\there"),
        ('"\\x41\\U0001F999"', "A\U0001f999"),  # Go escapes unknown to JSON
        ("`raw string`", "raw string"),
        ("bare", "bare"),
    ],
)
def test_parameter_values(raw: str, expected: Any) -> None:
    assert parse_parameter_value(raw) == expected


def test_parameters_block() -> None:
    text = 'num_ctx    8192\nstop       "</s>"\n\n   temperature 0.2  \n'

    assert parse_parameters(text) == {"num_ctx": 8192, "stop": ["</s>"], "temperature": 0.2}
    assert parse_parameters("") == {}
    assert parse_parameters(None) == {}


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2026-11-01T10:00:00.123456789+01:00", datetime(2026, 11, 1, 9, 0, 0, 123456, tzinfo=timezone.utc)),
        ("2026-11-01T09:00:00Z", datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc)),
        ("0001-01-01T00:00:00Z", None),
        ("not a date", None),
        ("", None),
        (None, None),
    ],
)
def test_ollama_timestamps(raw: Any, expected: datetime | None) -> None:
    assert parse_time(raw) == expected


def test_settings_from_environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    monkeypatch.setenv("OLLAMA_URL", " ollama:11434 ")
    monkeypatch.setenv("CHAT_URL", "http://chat.lan:3000/?models={model}")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PORT", "9000")

    settings = Settings.from_env()

    # OLLAMA_URL is only a seed: the connection store checks and normalizes it.
    assert settings.ollama_url == "ollama:11434"
    assert settings.chat_url == "http://chat.lan:3000/?models={model}"
    assert settings.data_dir == tmp_path
    assert settings.connections_file == tmp_path / "connections.json"
    assert settings.port == 9000


def test_settings_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("OLLAMA_URL", "CHAT_URL", "DATA_DIR", "PORT"):
        monkeypatch.delenv(name, raising=False)

    settings = Settings.from_env()

    assert settings.ollama_url is None
    assert settings.chat_url is None
    assert settings.data_dir == DEFAULT_DATA_DIR
    assert settings.port == 11450


def test_blank_variables_count_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OLLAMA_URL", "  ")
    monkeypatch.setenv("CHAT_URL", "")
    monkeypatch.setenv("DATA_DIR", "")

    settings = Settings.from_env()

    assert settings.ollama_url is None
    assert settings.chat_url is None
    assert settings.data_dir == DEFAULT_DATA_DIR
