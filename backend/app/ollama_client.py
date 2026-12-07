"""Async client for the Ollama HTTP API.

Every call goes to the one server set in OLLAMA_URL: the browser never picks the
target. Network failures become `OllamaUnavailable` and Ollama's own error
answers become `OllamaError`, which the API layer turns into JSON responses.
"""

from __future__ import annotations

import ast
import json
import re
from datetime import datetime, timezone
from typing import Any

import httpx

DEFAULT_TIMEOUT = httpx.Timeout(30.0, connect=5.0)
HEALTH_TIMEOUT = httpx.Timeout(3.0)
# Creating a variant only writes a manifest and a small params layer, but give
# slow disks plenty of room.
CREATE_TIMEOUT = httpx.Timeout(600.0, connect=5.0)
# A pull can run for hours; only the connection itself has a deadline.
STREAM_TIMEOUT = httpx.Timeout(None, connect=5.0)


class OllamaUnavailable(Exception):
    """Ollama could not be reached, or did not answer in time."""

    def __init__(self, message: str, *, timed_out: bool = False) -> None:
        super().__init__(message)
        self.timed_out = timed_out


class OllamaError(Exception):
    """Ollama answered with an error status."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class OllamaClient:
    def __init__(
        self,
        base_url: str,
        *,
        display_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.display_url = display_url or base_url
        self._http = httpx.AsyncClient(base_url=base_url, timeout=DEFAULT_TIMEOUT, transport=transport)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def version(self) -> str | None:
        data = await self._request("GET", "/api/version", timeout=HEALTH_TIMEOUT)
        return data.get("version") if isinstance(data, dict) else None

    async def running(self) -> list[dict[str, Any]]:
        data = await self._request("GET", "/api/ps")
        return _models(data)

    async def tags(self) -> list[dict[str, Any]]:
        data = await self._request("GET", "/api/tags")
        return _models(data)

    async def show(self, model: str) -> dict[str, Any]:
        data = await self._request("POST", "/api/show", json={"model": model})
        return data if isinstance(data, dict) else {}

    async def unload(self, model: str) -> None:
        # An empty generate request with keep_alive 0 evicts the model at once.
        await self._request("POST", "/api/generate", json={"model": model, "keep_alive": 0, "stream": False})

    async def create(self, payload: dict[str, Any]) -> None:
        await self._request("POST", "/api/create", json=payload, timeout=CREATE_TIMEOUT)

    async def delete(self, model: str) -> None:
        await self._request("DELETE", "/api/delete", json={"model": model})

    async def open_pull(self, model: str) -> httpx.Response:
        """Start a pull and return the open NDJSON response; the caller must close it."""
        request = self._http.build_request(
            "POST", "/api/pull", json={"model": model, "stream": True}, timeout=STREAM_TIMEOUT
        )
        try:
            response = await self._http.send(request, stream=True)
        except httpx.TransportError as exc:
            raise self._unavailable(exc) from exc
        if response.is_error:
            try:
                await response.aread()
            finally:
                await response.aclose()
            raise OllamaError(response.status_code, error_message(response))
        return response

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        timeout: httpx.Timeout = DEFAULT_TIMEOUT,
    ) -> Any:
        try:
            response = await self._http.request(method, path, json=json, timeout=timeout)
        except httpx.TransportError as exc:
            raise self._unavailable(exc) from exc
        if response.is_error:
            raise OllamaError(response.status_code, error_message(response))
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError as exc:
            raise OllamaError(502, "Ollama sent a response that is not JSON") from exc

    def _unavailable(self, exc: httpx.TransportError) -> OllamaUnavailable:
        if isinstance(exc, httpx.TimeoutException) and not isinstance(exc, httpx.ConnectTimeout):
            return OllamaUnavailable(f"Ollama at {self.display_url} did not answer in time", timed_out=True)
        reason = str(exc) or type(exc).__name__
        return OllamaUnavailable(f"Cannot reach Ollama at {self.display_url} ({reason})")


def _models(data: Any) -> list[dict[str, Any]]:
    models = data.get("models") if isinstance(data, dict) else None
    return [m for m in models if isinstance(m, dict)] if isinstance(models, list) else []


def error_message(response: httpx.Response) -> str:
    """Ollama reports errors as {"error": "..."}; fall back to the raw body."""
    try:
        data = response.json()
    except ValueError:
        data = None
    if isinstance(data, dict) and data.get("error"):
        return str(data["error"])
    text = response.text.strip()
    return text[:300] if text else f"Ollama returned HTTP {response.status_code}"


_INT = re.compile(r"[+-]?\d+")
_FRACTION = re.compile(r"(\.\d{6})\d+")


def parse_parameter_value(raw: str) -> Any:
    """Decode one value of /api/show's `parameters` text (printed with Go's %#v)."""
    value = raw.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"`":
        if value[0] == "`":
            return value[1:-1]
        try:
            return json.loads(value)
        except ValueError:
            pass
        try:  # Go escapes such as \x00 or \U0001F600 that JSON does not know
            decoded = ast.literal_eval(value)
            if isinstance(decoded, str):
                return decoded
        except (ValueError, SyntaxError):
            pass
        return value[1:-1]
    if value in ("true", "false"):
        return value == "true"
    if _INT.fullmatch(value):
        return int(value)
    try:
        return float(value)
    except ValueError:
        return value


def parse_parameters(text: str | None) -> dict[str, Any]:
    """Turn the `parameters` block of /api/show into a dict.

    The block has one `key value` pair per line, padded with spaces. A key may
    repeat (several `stop` sequences), which yields a list.
    """
    result: dict[str, Any] = {}
    for line in (text or "").splitlines():
        parts = line.strip().split(None, 1)
        if not parts:
            continue
        key = parts[0]
        value = parse_parameter_value(parts[1]) if len(parts) > 1 else ""
        if key not in result:
            result[key] = value
        elif isinstance(result[key], list):
            result[key].append(value)
        else:
            result[key] = [result[key], value]
    if "stop" in result and not isinstance(result["stop"], list):
        result["stop"] = [result["stop"]]
    return result


def parse_time(value: Any) -> datetime | None:
    """Parse Ollama's RFC 3339 timestamps (nanosecond precision, any offset)."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = _FRACTION.sub(r"\1", value.strip())
    if text.endswith(("Z", "z")):
        text = f"{text[:-1]}+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    # Go's zero time (year 1) means "not set".
    return parsed if parsed.year > 1970 else None
