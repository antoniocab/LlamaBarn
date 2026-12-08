from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import pytest

from app.config import DEFAULT_DATA_DIR, DOCKER_HOST, Settings, _addresses, _is_own_address, detect_local_ollama_url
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


# --- where a local Ollama is ------------------------------------------------------------

LOCALHOST = "http://localhost:11434"
HOST_BY_NAME = "http://host.docker.internal:11434"


def never(*_: Any) -> Any:
    raise AssertionError("not expected to be called")


def resolves_to(*addresses: str) -> Any:
    return lambda host: list(addresses) if host == DOCKER_HOST else []


def test_outside_a_container_ollama_is_on_localhost() -> None:
    assert detect_local_ollama_url(in_container=lambda: False, resolve=never, is_own_address=never) == LOCALHOST


def test_docker_desktop_reaches_the_host_by_name() -> None:
    url = detect_local_ollama_url(
        in_container=lambda: True, resolve=resolves_to("192.168.65.254"), is_own_address=lambda address: False
    )

    assert url == HOST_BY_NAME


def test_without_that_name_localhost_is_used() -> None:
    # Docker Engine on Linux, without `extra_hosts: host.docker.internal:host-gateway`.
    url = detect_local_ollama_url(in_container=lambda: True, resolve=resolves_to(), is_own_address=never)

    assert url == LOCALHOST


def test_on_the_host_network_localhost_is_the_host() -> None:
    # network_mode: host shares the host's addresses, so the name leads back to the container itself.
    url = detect_local_ollama_url(
        in_container=lambda: True,
        resolve=resolves_to("172.17.0.1", "fd00::1"),
        is_own_address={"172.17.0.1"}.__contains__,
    )

    assert url == LOCALHOST


def test_addresses_of_a_name() -> None:
    assert set(_addresses("localhost")) & {"127.0.0.1", "::1"}
    assert _addresses("not..a.name") == []


def test_own_addresses_are_told_apart() -> None:
    assert _is_own_address("127.0.0.1")
    assert not _is_own_address("192.0.2.1")  # TEST-NET-1: never assigned to a machine
