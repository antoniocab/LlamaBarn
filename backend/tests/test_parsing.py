from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pytest

from app.config import Settings, redact_url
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


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("http://localhost:11434/", "http://localhost:11434"),
        ("192.168.1.50:11434", "http://192.168.1.50:11434"),
        ("  https://ollama.example.lan  ", "https://ollama.example.lan"),
        ("http://[::1]:11434", "http://[::1]:11434"),
    ],
)
def test_ollama_url_is_normalized(raw: str, expected: str) -> None:
    assert Settings(ollama_url=raw).ollama_url == expected


@pytest.mark.parametrize("raw", ["", "   ", "ftp://ollama:21", "http://", "http://ollama:port"])
def test_invalid_ollama_url_is_refused(raw: str) -> None:
    with pytest.raises(ValueError):
        Settings(ollama_url=raw)


def test_credentials_are_redacted() -> None:
    assert redact_url("http://user:pw@ollama.lan:11434/base") == "http://ollama.lan:11434/base"
    assert redact_url("http://user:pw@[::1]:11434") == "http://[::1]:11434"
    assert redact_url("http://ollama.lan:11434") == "http://ollama.lan:11434"


def test_settings_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OLLAMA_URL", "ollama:11434")
    monkeypatch.setenv("PORT", "9000")

    settings = Settings.from_env()

    assert settings.ollama_url == "http://ollama:11434"
    assert settings.port == 9000


def test_settings_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OLLAMA_URL", raising=False)
    monkeypatch.delenv("PORT", raising=False)

    settings = Settings.from_env()

    assert settings.ollama_url == "http://host.docker.internal:11434"
    assert settings.port == 11450
