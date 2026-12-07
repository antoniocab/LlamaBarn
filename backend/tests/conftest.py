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
    """A fake Ollama server. Any request a test did not mock fails the test."""
    with respx.mock(base_url=OLLAMA_URL, assert_all_called=False) as router:
        yield router


@pytest.fixture
def make_client(ollama: respx.MockRouter, tmp_path: Path) -> Iterator[Callable[..., TestClient]]:
    opened: list[TestClient] = []

    def factory(**overrides: Any) -> TestClient:
        settings = Settings(**{"ollama_url": OLLAMA_URL, "static_dir": tmp_path / "no-ui", **overrides})
        client = TestClient(create_app(settings))
        client.__enter__()  # runs the lifespan, which opens the Ollama client
        opened.append(client)
        return client

    yield factory
    for client in opened:
        client.__exit__(None, None, None)


@pytest.fixture
def client(make_client: Callable[..., TestClient]) -> TestClient:
    return make_client()
