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
import math
import os
import re
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, Field, ValidationError, WithJsonSchema

from .errors import FieldError, InvalidFields
from .storage import StoreError, write_json_atomically, write_text_atomically
from .wol import MAC_PATTERN

logger = logging.getLogger("llamabarn")

# Accent colors a connection can take; the UI holds the matching shades.
PALETTE = ("orange", "amber", "lime", "teal", "sky", "indigo", "violet", "pink")
NAME_MAX = 40
URL_MAX = 2048
DEFAULT_PORTS = {"http": 80, "https": 443}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
# connections.json and its .bak: a server URL can hold a user and password
# (http://user:pass@host:11434), so only the user LlamaBarn runs as may read them.
PRIVATE_MODE = 0o600

# The most VRAM or RAM a server can be given, in GB.
MEMORY_GB_MAX = 4096
# GB written as text: digits, and at most two decimals after a point or a comma.
# "1,024" or "1.024" could mean a thousand: they are refused rather than guessed.
MEMORY_GB_TEXT = re.compile(r"[0-9]+(?:[.,][0-9]{1,2})?")
FIELDS = ("name", "url", "color", "chat_url", "mac_address", "wol_broadcast", "vram_gb", "ram_gb")


class Connection(BaseModel):
    """A saved Ollama server."""

    id: str
    name: str
    url: str
    color: str | None = None
    chat_url: str | None = None
    mac_address: str | None = None
    wol_broadcast: str | None = None
    vram_gb: float | None = Field(default=None, description="GB of VRAM the server has (1 GB = 1024³ bytes), as people set it; null if not set")
    ram_gb: float | None = Field(default=None, description="GB of system RAM the server has (1 GB = 1024³ bytes), as people set it; null if not set")


# What is sent for a server's memory reaches `normalize_memory_gb` as it is,
# so that a wrong value (text, true…) gets the field's own code, like any other field.
MemoryGbInput = Annotated[Any, WithJsonSchema({"anyOf": [{"type": "number"}, {"type": "null"}]})]


class ConnectionInput(BaseModel):
    """What the UI sends to add or edit a connection. Checked by `clean_connection`."""

    model_config = ConfigDict(extra="forbid")

    name: str = ""
    url: str = ""
    color: str | None = None
    chat_url: str | None = None
    mac_address: str | None = None
    wol_broadcast: str | None = None
    vram_gb: MemoryGbInput = Field(default=None, description=f"GB of VRAM (1 GB = 1024³ bytes), more than 0 and up to {MEMORY_GB_MAX}")
    ram_gb: MemoryGbInput = Field(default=None, description=f"GB of system RAM (1 GB = 1024³ bytes), more than 0 and up to {MEMORY_GB_MAX}")


class InvalidConnection(InvalidFields):
    """Some fields of a connection are wrong."""


class DuplicateConnection(InvalidConnection):
    """Another connection already has this URL or this name."""


class ConnectionNotFound(Exception):
    def __init__(self, connection_id: str) -> None:
        super().__init__(f"There is no connection with id {connection_id}.")
        self.connection_id = connection_id


# --- normalization ----------------------------------------------------------


def _split(value: str) -> Any:
    try:
        return urlsplit(value)
    except ValueError:
        raise FieldError("url_invalid", "That doesn't look like a valid URL.") from None


def _check_port(parts: Any) -> int | None:
    try:
        port = parts.port
    except ValueError:
        port = 0
    if port == 0:
        raise FieldError("url_bad_port", "The port must be a number from 1 to 65535.")
    return port


def normalize_url(raw: str) -> str:
    """`scheme://host[:port][/path]`: lowercase scheme and host, no default port, no trailing slash.

    Credentials (`user:password@`) are kept as typed. Raises FieldError with a
    message meant for people.
    """
    value = raw.strip()
    if not value:
        raise FieldError("url_required", "Enter the URL of the Ollama server.")
    if any(character.isspace() for character in value):
        raise FieldError("url_spaces", "A URL can't contain spaces.")
    if len(value) > URL_MAX:
        raise FieldError("url_too_long", "That URL is too long.")
    if "://" not in value:
        raise FieldError("url_no_scheme", "Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.")
    parts = _split(value)
    scheme = parts.scheme.lower()
    if scheme not in DEFAULT_PORTS:
        raise FieldError("url_bad_scheme", "Only http:// and https:// URLs are supported.")
    host = parts.hostname
    if not host:
        raise FieldError("url_no_host", "Add the server's address, e.g. http://192.168.1.50:11434.")
    port = _check_port(parts)
    if parts.query or parts.fragment or "?" in value or "#" in value:
        raise FieldError("url_query", "Remove the ?… or #… part: LlamaBarn needs the server's base URL.")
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
        raise FieldError("name_required", "Give the server a name.")
    if len(value) > NAME_MAX:
        raise FieldError("name_too_long", f"Keep the name to {NAME_MAX} characters or fewer.", max=NAME_MAX)
    if not value.isprintable():
        raise FieldError("name_invisible", "Use only visible characters in the name.")
    return value


def normalize_color(raw: str | None) -> str | None:
    value = (raw or "").strip().lower()
    if not value:
        return None
    if value not in PALETTE:
        colors = ", ".join(PALETTE)
        raise FieldError("color_invalid", f"Pick one of these colors: {colors}.", colors=colors)
    return value


def normalize_chat_url(raw: str | None) -> str | None:
    """An optional link to a chat app; `{model}` in it stands for the model name."""
    value = (raw or "").strip()
    if not value:
        return None
    if any(character.isspace() for character in value):
        raise FieldError("url_spaces", "A URL can't contain spaces.")
    if len(value) > URL_MAX:
        raise FieldError("url_too_long", "That URL is too long.")
    parts = _split(value)
    if "://" not in value or parts.scheme.lower() not in DEFAULT_PORTS:
        raise FieldError("chat_url_no_scheme", "Start the chat URL with http:// or https://.")
    if not parts.hostname:
        raise FieldError("chat_url_no_host", "Add the chat app's address, e.g. http://192.168.1.50:3000/?models={model}.")
    _check_port(parts)
    return value


def normalize_mac(raw: str | None) -> str | None:
    value = (raw or "").strip()
    if not value:
        return None
    if not MAC_PATTERN.fullmatch(value):
        raise FieldError("mac_invalid", "Use six pairs of hex digits, like AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF.")
    return value.replace("-", ":").upper()


def normalize_broadcast(raw: str | None) -> str | None:
    value = (raw or "").strip()
    if not value:
        return None
    try:
        return str(ipaddress.IPv4Address(value))
    except ValueError:
        raise FieldError("broadcast_invalid", "Enter an IPv4 address, such as 192.168.1.255.") from None


def normalize_memory_gb(raw: Any, *, code: str, memory: str, examples: str) -> float | None:
    """GB of VRAM or RAM, rounded to one decimal. Empty means not set.

    A number, or text such as "24" or "7,5". `code`, `memory` ("VRAM", "RAM")
    and `examples` make the FieldError about the field it is for.
    """
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    value = math.nan
    if isinstance(raw, str) and MEMORY_GB_TEXT.fullmatch(raw.strip()):
        value = float(raw.strip().replace(",", "."))
    elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
        with contextlib.suppress(OverflowError):  # an int too large for a float
            value = float(raw)
    gb = round(value, 1) if math.isfinite(value) else math.nan
    if not 0 < gb <= MEMORY_GB_MAX:  # NaN fails this too
        raise FieldError(
            code,
            f"Enter the {memory} in GB, a number from 0.1 to {MEMORY_GB_MAX} such as {examples}, or leave it empty.",
            max=MEMORY_GB_MAX,
        )
    return gb


def normalize_vram(raw: Any) -> float | None:
    return normalize_memory_gb(raw, code="vram_invalid", memory="VRAM", examples="24 or 7.5")


def normalize_ram(raw: Any) -> float | None:
    return normalize_memory_gb(raw, code="ram_invalid", memory="RAM", examples="64 or 15.5")


_NORMALIZERS = {
    "name": normalize_name,
    "url": normalize_url,
    "color": normalize_color,
    "chat_url": normalize_chat_url,
    "mac_address": normalize_mac,
    "wol_broadcast": normalize_broadcast,
    "vram_gb": normalize_vram,
    "ram_gb": normalize_ram,
}


def clean_connection(data: ConnectionInput) -> dict[str, Any]:
    """Normalized fields, or InvalidConnection listing every field that is wrong."""
    values: dict[str, Any] = {}
    problems: dict[str, FieldError] = {}
    for field in FIELDS:
        try:
            values[field] = _NORMALIZERS[field](getattr(data, field))
        except FieldError as exc:
            problems[field] = exc
        except ValueError as exc:
            problems[field] = FieldError("invalid", str(exc))
    if problems:
        raise InvalidConnection(problems)
    return values


def find_duplicates(
    fields: dict[str, Any], saved: list[Connection], exclude: str | None = None
) -> dict[str, FieldError]:
    """Problems for a URL or a name another connection already has (names ignore case)."""
    problems: dict[str, FieldError] = {}
    server = redact_url(fields["url"])
    name = fields["name"].casefold()
    for other in saved:
        if other.id == exclude:
            continue
        if "url" not in problems and redact_url(other.url) == server:
            problems["url"] = FieldError(
                "url_duplicate", f"This server is already added as “{other.name}”.", name=other.name
            )
        if "name" not in problems and other.name.casefold() == name:
            problems["name"] = FieldError(
                "name_duplicate", f"There's already a server named “{other.name}”.", name=other.name
            )
    return problems


def seed_name(url: str) -> str:
    host = urlsplit(url).hostname or ""
    return "Local Ollama" if host in LOCAL_HOSTS else host[:NAME_MAX] or "Ollama"


@dataclass
class SkippedEntry:
    """An entry of an import file that was not added, and why."""

    index: int
    name: str | None
    reason: str  # "invalid" or "duplicate"
    problems: dict[str, FieldError] = field(default_factory=dict)


@dataclass
class ImportReport:
    imported: list[Connection] = field(default_factory=list)
    skipped: list[SkippedEntry] = field(default_factory=list)


def _entry_name(entry: Any) -> str | None:
    """The name an import entry gives itself, to tell people which one was skipped."""
    name = entry.get("name") if isinstance(entry, dict) else None
    if not isinstance(name, str):
        return None
    cleaned = " ".join(name.split())
    return cleaned[: NAME_MAX * 2] or None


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
            for path in (self.path, self._backup_path):
                try:
                    if not path.is_symlink() and path.is_file() and path.stat().st_mode & 0o077:
                        path.chmod(PRIVATE_MODE)
                except OSError:
                    logger.warning("Could not restrict permissions on %s", path)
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
                    logger.warning("Skipping connection #%d in %s: %s", index + 1, self.path, type(exc).__name__)
                    changed = True
                    continue
                items.append(item)
                changed = changed or fixed
            self._items = items
            if changed:
                try:
                    write_text_atomically(self._backup_path, text, PRIVATE_MODE)
                    logger.warning("Kept the original file as %s", self._backup_path)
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
                logger.warning("Ignoring OLLAMA_URL: %s", exc)
                return None
            try:
                chat = normalize_chat_url(chat_url)
            except ValueError as exc:
                logger.warning("Ignoring CHAT_URL: %s", exc)
                chat = None
            if any(redact_url(item.url) == redact_url(normalized) for item in self._items):
                return None
            connection = Connection(
                id=self._new_id(self._items), name=seed_name(normalized), url=normalized, color=PALETTE[0], chat_url=chat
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
            connection = Connection(id=self._new_id(self._items), **fields)
            items = [*self._items, connection]
            self._write(items)
            self._items = items
            return connection

    def update(self, connection_id: str, data: ConnectionInput, *, clear_credentials: bool = False) -> Connection:
        with self._lock:
            current = self.get(connection_id)
            if current is None:
                raise ConnectionNotFound(connection_id)
            fields = clean_connection(data)
            # Never transfer credentials to a different scheme, host, port or path.
            for key in ("url", "chat_url"):
                original = getattr(current, key)
                if clear_credentials and fields[key]:
                    fields[key] = redact_url(fields[key])
                elif original and fields[key] == redact_url(original):
                    fields[key] = original
            duplicates = find_duplicates(fields, self._items, exclude=connection_id)
            if duplicates:
                raise DuplicateConnection(duplicates)
            connection = Connection(id=connection_id, **fields)
            items = [connection if item.id == connection_id else item for item in self._items]
            self._write(items)
            self._items = items
            return connection

    def import_entries(self, entries: list[Any]) -> ImportReport:
        """Add the connections of an export file. Each entry is checked like a new connection.

        Entries that are not valid, or that repeat a saved server (or an earlier
        entry), are skipped and reported; the rest are saved, with new ids, in one write.
        """
        with self._lock:
            items = list(self._items)
            report = ImportReport()
            for index, entry in enumerate(entries):
                name = _entry_name(entry)
                if not isinstance(entry, dict):
                    report.skipped.append(SkippedEntry(index, name, "invalid"))
                    continue
                try:
                    data = ConnectionInput.model_validate({key: entry[key] for key in FIELDS if key in entry})
                    fields = clean_connection(data)
                except ValidationError as exc:
                    problems = {
                        str(error["loc"][0]): FieldError("invalid", "This value has the wrong type.")
                        for error in exc.errors()
                        if error.get("loc")
                    }
                    report.skipped.append(SkippedEntry(index, name, "invalid", problems))
                    continue
                except InvalidConnection as exc:
                    report.skipped.append(SkippedEntry(index, name, "invalid", exc.problems))
                    continue
                duplicates = find_duplicates(fields, items)
                if duplicates:
                    report.skipped.append(SkippedEntry(index, name, "duplicate", duplicates))
                    continue
                connection = Connection(id=self._new_id(items), **fields)
                items.append(connection)
                report.imported.append(connection)
            if report.imported:
                self._write(items)
                self._items = items
            return report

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

    @staticmethod
    def _new_id(taken: list[Connection]) -> str:
        while True:
            candidate = str(uuid.uuid4())
            if all(item.id != candidate for item in taken):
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
        with contextlib.suppress(OSError):
            os.chmod(self._backup_path, PRIVATE_MODE)
        logger.error("Cannot use %s: %s. Moved it to %s and started with no connections.", self.path, reason, self._backup_path)

    def _write(self, items: list[Connection]) -> None:
        write_json_atomically(self.path, {"connections": [item.model_dump() for item in items]}, mode=PRIVATE_MODE)
