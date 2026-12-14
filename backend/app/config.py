"""Runtime settings, read once from environment variables."""

from __future__ import annotations

import os
import socket
from collections.abc import Callable
from dataclasses import dataclass, field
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


LOCALHOST_OLLAMA_URL = "http://localhost:11434"
DOCKER_HOST = "host.docker.internal"
DOCKER_HOST_OLLAMA_URL = f"http://{DOCKER_HOST}:11434"


def _in_container() -> bool:
    return Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


def _addresses(host: str) -> list[str]:
    try:
        found = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except (OSError, UnicodeError):
        return []
    return sorted({str(info[4][0]) for info in found})


def _is_own_address(address: str) -> bool:
    """Whether the address belongs to this network (namespace): only then can a socket bind to it."""
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    try:
        with socket.socket(family, socket.SOCK_DGRAM) as sock:
            sock.bind((address, 0))
    except OSError:
        return False
    return True


def detect_local_ollama_url(
    *,
    in_container: Callable[[], bool] = _in_container,
    resolve: Callable[[str], list[str]] = _addresses,
    is_own_address: Callable[[str], bool] = _is_own_address,
) -> str:
    """Where an Ollama on the same machine is most likely reachable, to suggest it in the UI.

    Outside a container: localhost. In one, host.docker.internal when that name
    leads to the host (Docker Desktop, or `extra_hosts: host-gateway` on Linux).
    It does not when the name doesn't resolve, nor with `network_mode: host`:
    the container then shares the host's network, so the name points at one of
    its own addresses, and localhost is the host itself.
    """
    if not in_container():
        return LOCALHOST_OLLAMA_URL
    addresses = resolve(DOCKER_HOST)
    if not addresses or any(is_own_address(address) for address in addresses):
        return LOCALHOST_OLLAMA_URL
    return DOCKER_HOST_OLLAMA_URL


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
    password: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if self.password is not None and not self.password.strip():
            raise ValueError("LLAMABARN_PASSWORD cannot contain only whitespace")

    @property
    def connections_file(self) -> Path:
        return self.data_dir / "connections.json"

    @property
    def benchmarks_file(self) -> Path:
        return self.data_dir / "benchmarks.json"

    @property
    def presets_file(self) -> Path:
        return self.data_dir / "presets.json"

    @classmethod
    def from_env(cls) -> Settings:
        port = os.environ.get("PORT", "").strip()
        data_dir = os.environ.get("DATA_DIR", "").strip()
        return cls(
            password=os.environ.get("LLAMABARN_PASSWORD") or None,
            port=int(port) if port else DEFAULT_PORT,
            data_dir=Path(data_dir) if data_dir else DEFAULT_DATA_DIR,
            ollama_url=os.environ.get("OLLAMA_URL", "").strip() or None,
            chat_url=os.environ.get("CHAT_URL", "").strip() or None,
        )
