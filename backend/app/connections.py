"""The Ollama servers LlamaBarn manages, saved in DATA_DIR/connections.json.

There is no database: the file is rewritten atomically on every change. URLs
are normalized before they are stored or compared, so one server cannot be
added twice by typing its address a little differently.
"""

from __future__ import annotations

import contextlib
import ipaddress
import json
import logging
import os
import shutil
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, ValidationError

from .wol import MAC_PATTERN

logger = logging.getLogger("llamabarn")

# Accent colors a connection can take; the UI holds the matching shades.
PALETTE = ("orange", "amber", "lime", "teal", "sky", "indigo", "violet", "pink")
NAME_MAX = 40
URL_MAX = 2048
DEFAULT_PORTS = {"http": 80, "https": 443}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
FIELDS = ("name", "url", "color", "chat_url", "mac_address", "wol_broadcast")


class Connection(BaseModel):
    """A saved Ollama server."""

    id: str
    name: str
    url: str
    color: str | None = None
    chat_url: str | None = None
    mac_address: str | None = None
    wol_broadcast: str | None = None


class ConnectionInput(BaseModel):
    """What the UI sends to add or edit a connection. Checked by `clean_connection`."""

    model_config = ConfigDict(extra="forbid")

    name: str = ""
    url: str = ""
    color: str | None = None
    chat_url: str | None = None
    mac_address: str | None = None
    wol_broadcast: str | None = None


class InvalidConnection(Exception):
    """Some fields are wrong; `errors` maps each to a message for people."""

    def __init__(self, errors: dict[str, str]) -> None:
        super().__init__(" ".join(errors.values()))
        self.errors = errors


class DuplicateConnection(InvalidConnection):
    """Another connection already has this URL or this name."""


class ConnectionNotFound(Exception):
    def __init__(self, connection_id: str) -> None:
        super().__init__(f"There is no connection with id {connection_id}.")


class StoreError(Exception):
    """connections.json could not be written."""


# --- normalization ----------------------------------------------------------


def _split(value: str) -> Any:
    try:
        return urlsplit(value)
    except ValueError:
        raise ValueError("That doesn't look like a valid URL.") from None


def _check_port(parts: Any) -> int | None:
    try:
        port = parts.port
    except ValueError:
        port = 0
    if port == 0:
        raise ValueError("The port must be a number from 1 to 65535.")
    return port


def normalize_url(raw: str) -> str:
    """`scheme://host[:port][/path]`: lowercase scheme and host, no default port, no trailing slash.

    Credentials (`user:password@`) are kept as typed. Raises ValueError with a
    message meant for people.
    """
    value = raw.strip()
    if not value:
        raise ValueError("Enter the URL of the Ollama server.")
    if any(character.isspace() for character in value):
        raise ValueError("A URL can't contain spaces.")
    if len(value) > URL_MAX:
        raise ValueError("That URL is too long.")
    if "://" not in value:
        raise ValueError("Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.")
    parts = _split(value)
    scheme = parts.scheme.lower()
    if scheme not in DEFAULT_PORTS:
        raise ValueError("Only http:// and https:// URLs are supported.")
    host = parts.hostname
    if not host:
        raise ValueError("Add the server's address, e.g. http://192.168.1.50:11434.")
    port = _check_port(parts)
    if parts.query or parts.fragment or "?" in value or "#" in value:
        raise ValueError("Remove the ?… or #… part: LlamaBarn needs the server's base URL.")
    netloc = f"[{host}]" if ":" in host else host
    if port is not None and port != DEFAULT_PORTS[scheme]:
        netloc = f"{netloc}:{port}"
    userinfo, at, _ = parts.netloc.rpartition("@")
    if at:
        netloc = f"{userinfo}@{netloc}"
    return urlunsplit((scheme, netloc, parts.path.rstrip("/"), "", ""))


def redact_url(url: str) -> str:
    """The URL without any `user:password@`, to show or compare."""
    parts = urlsplit(url)
    if parts.username is None and parts.password is None:
        return url
    host = parts.hostname or ""
    if ":" in host:  # IPv6 literal
        host = f"[{host}]"
    if parts.port is not None:
        host = f"{host}:{parts.port}"
    return urlunsplit(parts._replace(netloc=host))


def host_port(url: str) -> str:
    """`192.168.1.50:11434`, with the scheme's default port spelled out."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    port = parts.port or DEFAULT_PORTS.get(parts.scheme, 80)
    return f"{host}:{port}"


def normalize_name(raw: str | None) -> str:
    value = " ".join((raw or "").split())
    if not value:
        raise ValueError("Give the server a name.")
    if len(value) > NAME_MAX:
        raise ValueError(f"Keep the name to {NAME_MAX} characters or fewer.")
    if not value.isprintable():
        raise ValueError("Use only visible characters in the name.")
    return value


def normalize_color(raw: str | None) -> str | None:
    value = (raw or "").strip().lower()
    if not value:
        return None
    if value not in PALETTE:
        raise ValueError(f"Pick one of these colors: {', '.join(PALETTE)}.")
    return value


def normalize_chat_url(raw: str | None) -> str | None:
    """An optional link to a chat app; `{model}` in it stands for the model name."""
    value = (raw or "").strip()
    if not value:
        return None
    if any(character.isspace() for character in value):
        raise ValueError("A URL can't contain spaces.")
    if len(value) > URL_MAX:
        raise ValueError("That URL is too long.")
    parts = _split(value)
    if "://" not in value or parts.scheme.lower() not in DEFAULT_PORTS:
        raise ValueError("Start the chat URL with http:// or https://.")
    if not parts.hostname:
        raise ValueError("Add the chat app's address, e.g. http://192.168.1.50:3000/?models={model}.")
    _check_port(parts)
    return value


def normalize_mac(raw: str | None) -> str | None:
    value = (raw or "").strip()
    if not value:
        return None
    if not MAC_PATTERN.fullmatch(value):
        raise ValueError("Use six pairs of hex digits, like AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF.")
    return value.replace("-", ":").upper()


def normalize_broadcast(raw: str | None) -> str | None:
    value = (raw or "").strip()
    if not value:
        return None
    try:
        return str(ipaddress.IPv4Address(value))
    except ValueError:
        raise ValueError("Enter an IPv4 address, such as 192.168.1.255.") from None


_NORMALIZERS = {
    "name": normalize_name,
    "url": normalize_url,
    "color": normalize_color,
    "chat_url": normalize_chat_url,
    "mac_address": normalize_mac,
    "wol_broadcast": normalize_broadcast,
}


def clean_connection(data: ConnectionInput) -> dict[str, Any]:
    """Normalized fields, or InvalidConnection listing every field that is wrong."""
    values: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for field in FIELDS:
        try:
            values[field] = _NORMALIZERS[field](getattr(data, field))
        except ValueError as exc:
            errors[field] = str(exc)
    if errors:
        raise InvalidConnection(errors)
    return values


def find_duplicates(fields: dict[str, Any], saved: list[Connection], exclude: str | None = None) -> dict[str, str]:
    """Errors for a URL or a name another connection already has (names ignore case)."""
    errors: dict[str, str] = {}
    server = redact_url(fields["url"])
    name = fields["name"].casefold()
    for other in saved:
        if other.id == exclude:
            continue
        if "url" not in errors and redact_url(other.url) == server:
            errors["url"] = f"This server is already added as “{other.name}”."
        if "name" not in errors and other.name.casefold() == name:
            errors["name"] = f"There's already a server named “{other.name}”."
    return errors


def seed_name(url: str) -> str:
    host = urlsplit(url).hostname or ""
    return "Local Ollama" if host in LOCAL_HOSTS else host[:NAME_MAX] or "Ollama"


# --- the file ---------------------------------------------------------------


class ConnectionStore:
    """The saved connections, held in memory and written through to a JSON file."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._items: list[Connection] = []
        self._lock = threading.RLock()

    @property
    def is_empty(self) -> bool:
        return not self._items

    def list(self) -> list[Connection]:
        return list(self._items)

    def get(self, connection_id: str) -> Connection | None:
        return next((item for item in self._items if item.id == connection_id), None)

    def load(self) -> None:
        """Read the file. Entries that cannot be used are left out, and the original is kept as .bak."""
        with self._lock:
            self._items = []
            try:
                text = self.path.read_text(encoding="utf-8")
            except FileNotFoundError:
                return
            except OSError as exc:
                logger.error("Cannot read %s (%s): starting with no connections", self.path, exc.strerror or exc)
                return
            if not text.strip():
                return
            try:
                data = json.loads(text)
            except ValueError as exc:
                self._set_aside(f"it is not valid JSON ({exc})")
                return
            entries = data.get("connections") if isinstance(data, dict) else data
            if not isinstance(entries, list):
                self._set_aside("it has no list of connections")
                return

            items: list[Connection] = []
            changed = False
            for index, entry in enumerate(entries):
                try:
                    item, fixed = self._from_file(entry, items)
                except (InvalidConnection, ValidationError, TypeError, ValueError) as exc:
                    logger.warning("Skipping connection #%d in %s: %s", index + 1, self.path, exc)
                    changed = True
                    continue
                items.append(item)
                changed = changed or fixed
            self._items = items
            if changed:
                with contextlib.suppress(OSError):
                    shutil.copyfile(self.path, self._backup_path)
                    logger.warning("Kept the original file as %s", self._backup_path)
                try:
                    self._write(items)
                except StoreError as exc:
                    logger.error("%s", exc)

    def seed(self, url: str | None, chat_url: str | None = None) -> Connection | None:
        """Add OLLAMA_URL (and CHAT_URL) as the first connection, when there is none yet."""
        with self._lock:
            if self._items or not url or not url.strip():
                return None
            value = url.strip()
            if "://" not in value:  # OLLAMA_URL has always accepted host:port
                value = f"http://{value}"
            try:
                normalized = normalize_url(value)
            except ValueError as exc:
                logger.warning("Ignoring OLLAMA_URL=%r: %s", url, exc)
                return None
            try:
                chat = normalize_chat_url(chat_url)
            except ValueError as exc:
                logger.warning("Ignoring CHAT_URL=%r: %s", chat_url, exc)
                chat = None
            if any(redact_url(item.url) == redact_url(normalized) for item in self._items):
                return None
            connection = Connection(
                id=self._new_id(), name=seed_name(normalized), url=normalized, color=PALETTE[0], chat_url=chat
            )
            self._items = [connection]
            try:
                self._write(self._items)
            except StoreError as exc:
                logger.error("%s: the connection from OLLAMA_URL is only kept until LlamaBarn stops", exc)
            logger.info("Added “%s” (%s) from OLLAMA_URL", connection.name, redact_url(connection.url))
            return connection

    def create(self, data: ConnectionInput) -> Connection:
        fields = clean_connection(data)
        with self._lock:
            duplicates = find_duplicates(fields, self._items)
            if duplicates:
                raise DuplicateConnection(duplicates)
            connection = Connection(id=self._new_id(), **fields)
            items = [*self._items, connection]
            self._write(items)
            self._items = items
            return connection

    def update(self, connection_id: str, data: ConnectionInput) -> Connection:
        with self._lock:
            if self.get(connection_id) is None:
                raise ConnectionNotFound(connection_id)
            fields = clean_connection(data)
            duplicates = find_duplicates(fields, self._items, exclude=connection_id)
            if duplicates:
                raise DuplicateConnection(duplicates)
            connection = Connection(id=connection_id, **fields)
            items = [connection if item.id == connection_id else item for item in self._items]
            self._write(items)
            self._items = items
            return connection

    def delete(self, connection_id: str) -> Connection:
        with self._lock:
            connection = self.get(connection_id)
            if connection is None:
                raise ConnectionNotFound(connection_id)
            items = [item for item in self._items if item.id != connection_id]
            self._write(items)
            self._items = items
            return connection

    # --- helpers --------------------------------------------------------------

    @property
    def _backup_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.bak")

    def _new_id(self) -> str:
        while True:
            candidate = str(uuid.uuid4())
            if self.get(candidate) is None:
                return candidate

    def _from_file(self, entry: Any, taken: list[Connection]) -> tuple[Connection, bool]:
        if not isinstance(entry, dict):
            raise TypeError("expected an object")
        data = ConnectionInput.model_validate({key: entry[key] for key in FIELDS if key in entry})
        fields = clean_connection(data)
        duplicates = find_duplicates(fields, taken)
        if duplicates:
            raise InvalidConnection(duplicates)
        raw_id = entry.get("id")
        if isinstance(raw_id, str) and raw_id.strip() and all(item.id != raw_id.strip() for item in taken):
            return Connection(id=raw_id.strip(), **fields), raw_id != raw_id.strip()
        new_id = str(uuid.uuid4())
        return Connection(id=new_id, **fields), True

    def _set_aside(self, reason: str) -> None:
        try:
            os.replace(self.path, self._backup_path)
        except OSError as exc:
            logger.error("Cannot use %s (%s) nor move it aside: %s", self.path, reason, exc)
            return
        logger.error("Cannot use %s: %s. Moved it to %s and started with no connections.", self.path, reason, self._backup_path)

    def _write(self, items: list[Connection]) -> None:
        payload = {"connections": [item.model_dump() for item in items]}
        text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            handle, temporary = tempfile.mkstemp(dir=self.path.parent, prefix=".connections-", suffix=".tmp")
            try:
                with os.fdopen(handle, "w", encoding="utf-8") as file:
                    file.write(text)
                    file.flush()
                    os.fsync(file.fileno())
                os.chmod(temporary, 0o644)
                os.replace(temporary, self.path)
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(temporary)
                raise
        except OSError as exc:
            raise StoreError(f"Couldn't save {self.path}: {exc.strerror or exc}") from exc
