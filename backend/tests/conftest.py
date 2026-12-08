from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

OLLAMA_URL = "http://ollama.test:11434"


@pytest.fixture
def ollama() -> Iterator[respx.MockRouter]:
    """A fake Ollama server. A request to anything not mocked fails the test."""
    with respx.mock(base_url=OLLAMA_URL, assert_all_called=False) as router:
        yield router


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def make_client(ollama: respx.MockRouter, tmp_path: Path, data_dir: Path) -> Iterator[Callable[..., TestClient]]:
    """Start the app. Unless told otherwise, OLLAMA_URL adds the fake server as the first connection."""
    opened: list[TestClient] = []

    def factory(**overrides: Any) -> TestClient:
        options: dict[str, Any] = {
            "ollama_url": OLLAMA_URL,
            "static_dir": tmp_path / "no-ui",
            "data_dir": data_dir,
            "health_timeout": 0.5,
            "test_timeout": 0.5,
            **overrides,
        }
        client = TestClient(create_app(Settings(**options)))
        client.__enter__()  # runs the lifespan, which loads the connections
        opened.append(client)
        return client

    yield factory
    for client in opened:
        client.__exit__(None, None, None)


@pytest.fixture
def client(make_client: Callable[..., TestClient]) -> TestClient:
    """The app with one connection, the fake Ollama, which every request names."""
    client = make_client()
    connection = client.get("/api/connections").json()["connections"][0]
    client.params = {"connection_id": connection["id"]}
    return client


@pytest.fixture
def empty_client(make_client: Callable[..., TestClient]) -> TestClient:
    """The app on its very first start: no OLLAMA_URL, nothing saved."""
    return make_client(ollama_url=None)
