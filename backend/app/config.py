"""Runtime settings, read once from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_PORT = 11450
ROOT = Path(__file__).resolve().parents[2]

# The built UI sits at the same place relative to this file in the repository
# and in the Docker image: <root>/frontend/dist.
DEFAULT_STATIC_DIR = ROOT / "frontend" / "dist"
# In a checkout, the ./data folder that docker-compose.yml also mounts; the
# image sets DATA_DIR=/data.
DEFAULT_DATA_DIR = ROOT / "data"

# Checking whether each server answers: short, so a machine that is off shows
# up as offline at once. A test from the connection form may take a bit longer.
HEALTH_TIMEOUT = 2.0
TEST_TIMEOUT = 4.0


def _in_container() -> bool:
    return Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


@dataclass(frozen=True)
class Settings:
    port: int = DEFAULT_PORT
    static_dir: Path = DEFAULT_STATIC_DIR
    data_dir: Path = DEFAULT_DATA_DIR
    # Optional: the first connection to add when none is saved yet (as in v1).
    ollama_url: str | None = None
    chat_url: str | None = None
    health_timeout: float = HEALTH_TIMEOUT
    test_timeout: float = TEST_TIMEOUT

    @property
    def connections_file(self) -> Path:
        return self.data_dir / "connections.json"

    @property
    def local_ollama_url(self) -> str:
        """Where an Ollama on the same machine usually is, to suggest it in the UI."""
        host = "host.docker.internal" if _in_container() else "localhost"
        return f"http://{host}:11434"

    @classmethod
    def from_env(cls) -> Settings:
        port = os.environ.get("PORT", "").strip()
        data_dir = os.environ.get("DATA_DIR", "").strip()
        return cls(
            port=int(port) if port else DEFAULT_PORT,
            data_dir=Path(data_dir) if data_dir else DEFAULT_DATA_DIR,
            ollama_url=os.environ.get("OLLAMA_URL", "").strip() or None,
            chat_url=os.environ.get("CHAT_URL", "").strip() or None,
        )
