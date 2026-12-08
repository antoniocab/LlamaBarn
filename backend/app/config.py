"""Runtime settings, read once from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

DEFAULT_OLLAMA_URL = "http://host.docker.internal:11434"
DEFAULT_PORT = 11450

# The built UI sits at the same place relative to this file in the repository
# and in the Docker image: <root>/frontend/dist.
DEFAULT_STATIC_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"


def normalize_url(url: str) -> str:
    """Accept `host:port` or a full URL and return `scheme://host:port[/path]`."""
    url = url.strip()
    if not url:
        raise ValueError("OLLAMA_URL is empty")
    if "://" not in url:
        url = f"http://{url}"
    parts = urlsplit(url)
    try:
        parts.port  # noqa: B018 - raises ValueError on a malformed port
    except ValueError:
        raise ValueError(f"OLLAMA_URL has an invalid port: {url!r}") from None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"OLLAMA_URL must be an http(s) URL, got {url!r}")
    return url.rstrip("/")


def redact_url(url: str) -> str:
    """Drop any `user:password@` from a URL so it can be shown in the UI."""
    parts = urlsplit(url)
    if parts.username is None and parts.password is None:
        return url
    host = parts.hostname or ""
    if ":" in host:  # IPv6 literal
        host = f"[{host}]"
    if parts.port is not None:
        host = f"{host}:{parts.port}"
    return urlunsplit(parts._replace(netloc=host))


@dataclass(frozen=True)
class Settings:
    ollama_url: str = DEFAULT_OLLAMA_URL
    port: int = DEFAULT_PORT
    static_dir: Path = DEFAULT_STATIC_DIR

    def __post_init__(self) -> None:
        object.__setattr__(self, "ollama_url", normalize_url(self.ollama_url))

    @property
    def public_ollama_url(self) -> str:
        """OLLAMA_URL without credentials."""
        return redact_url(self.ollama_url)

    @classmethod
    def from_env(cls) -> Settings:
        port = os.environ.get("PORT", "").strip()
        return cls(
            ollama_url=os.environ.get("OLLAMA_URL", "").strip() or DEFAULT_OLLAMA_URL,
            port=int(port) if port else DEFAULT_PORT,
        )
