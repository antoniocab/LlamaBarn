"""Is Ollama there? A quick check of one server, with failures explained in plain words.

Each failure also has a code and the values in its sentences, so that the web
UI can say the same in the language of the person using it.
"""

from __future__ import annotations

import asyncio
import errno
import socket
import ssl
from dataclasses import dataclass, field
from typing import Any

import httpx

from .connections import host_port

OLLAMA_PORT = 11434
_UNREACHABLE = {
    code for code in (errno.EHOSTUNREACH, errno.ENETUNREACH, getattr(errno, "EHOSTDOWN", None)) if code is not None
}
# What the resolver says when a name doesn't resolve (macOS, glibc, musl, Windows),
# for errors that arrive without the socket.gaierror behind them.
_DNS_MESSAGES = (
    "nodename nor servname",
    "name or service not known",
    "temporary failure in name resolution",
    "no address associated with hostname",
    "name does not resolve",
    "getaddrinfo failed",
)


@dataclass(frozen=True)
class Failure:
    error: str
    hint: str | None = None
    code: str = "connect_failed"
    params: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ProbeResult:
    online: bool
    version: str | None = None
    error: str | None = None
    hint: str | None = None
    error_code: str | None = None
    error_params: dict[str, Any] | None = None

    @classmethod
    def failed(cls, failure: Failure) -> ProbeResult:
        return cls(
            online=False, error=failure.error, hint=failure.hint, error_code=failure.code, error_params=failure.params
        )


def _causes(exc: BaseException) -> list[BaseException]:
    """The exception, its causes and contexts, and the members of exception groups."""
    found: list[BaseException] = []
    seen: set[int] = set()
    stack: list[BaseException | None] = [exc]
    while stack:
        current = stack.pop()
        if current is None or id(current) in seen:
            continue
        seen.add(id(current))
        found.append(current)
        stack.extend((current.__cause__, current.__context__))
        stack.extend(getattr(current, "exceptions", ()))
    return found


def timeout_failure(url: str, seconds: float, *, connected: bool = False) -> Failure:
    where = host_port(url)
    params = {"where": where, "seconds": seconds}
    if connected:
        return Failure(
            f"{where} accepted the connection but didn't answer within {seconds:g} s.",
            "Ollama may be busy loading a model. Try again in a moment.",
            "slow_answer",
            params,
        )
    return Failure(
        f"No answer from {where} within {seconds:g} s.",
        "Check that the machine is on and reachable from LlamaBarn (same network or VPN), "
        "and that no firewall blocks the port.",
        "no_answer",
        params,
    )


def describe_transport_error(exc: httpx.TransportError, url: str, seconds: float | None = None) -> Failure:
    """Turn httpx's network errors into a sentence and, when possible, what to do about it."""
    where = host_port(url)
    host = where.rpartition(":")[0]
    if isinstance(exc, httpx.TimeoutException):
        return timeout_failure(url, seconds or 0, connected=not isinstance(exc, httpx.ConnectTimeout))

    causes = _causes(exc)
    codes = {cause.errno for cause in causes if isinstance(cause, OSError) and isinstance(cause.errno, int)}
    text = " ".join(str(cause) for cause in causes).lower()

    if any(isinstance(cause, socket.gaierror) for cause in causes) or any(m in text for m in _DNS_MESSAGES):
        return Failure(
            f"Can't find a host named {host}.",
            "Check the spelling, or use the IP address instead.",
            "unknown_host",
            {"host": host},
        )
    if any(isinstance(cause, ssl.SSLError) for cause in causes):
        return Failure(
            f"The secure connection to {where} failed.",
            "If the server doesn't use HTTPS, start the URL with http:// instead.",
            "tls_failed",
            {"where": where},
        )
    if errno.ECONNREFUSED in codes or any(isinstance(c, ConnectionRefusedError) for c in causes) or "refused" in text:
        hint = (
            "Ollama isn't listening there. Start it, and if it runs on another machine set "
            "OLLAMA_HOST=0.0.0.0 there so it accepts connections from the network."
        )
        default_port = where.endswith(f":{OLLAMA_PORT}")
        if not default_port:
            hint += f" Ollama's default port is {OLLAMA_PORT}."
        return Failure(
            f"Connection refused by {where}.",
            hint,
            "refused",
            {"where": where, "port": OLLAMA_PORT, "default_port": default_port},
        )
    if codes & _UNREACHABLE:
        return Failure(
            f"No route to {host}: the host is unreachable.",
            "Check the IP address, and that the machine is on and on the same network or VPN as LlamaBarn.",
            "unreachable",
            {"host": host},
        )
    if errno.ETIMEDOUT in codes:
        return timeout_failure(url, seconds or 0)
    reason = str(exc) or type(exc).__name__
    return Failure(f"Couldn't connect to {where} ({reason}).", None, "connect_failed", {"where": where, "detail": reason})


def describe_http_error(response: httpx.Response, url: str) -> Failure:
    where = host_port(url)
    status = response.status_code
    if status in (401, 403):
        return Failure(
            f"{where} refused access (HTTP {status}).",
            "If a proxy in front of Ollama asks for a password, put it in the URL: http://user:password@host:port.",
            "access_denied",
            {"where": where, "status": status},
        )
    if status == 404:
        return Failure(
            f"{where} answered, but not like Ollama: it has no /api/version.",
            "Use Ollama's base URL, without /api, e.g. http://192.168.1.50:11434.",
            "no_version_endpoint",
            {"where": where},
        )
    return Failure(f"{where} answered HTTP {status}.", None, "http_error", {"where": where, "status": status})


async def _probe(http: httpx.AsyncClient, url: str, seconds: float) -> ProbeResult:
    try:
        response = await http.get(f"{url}/api/version", timeout=httpx.Timeout(seconds))
    except httpx.TransportError as exc:
        return ProbeResult.failed(describe_transport_error(exc, url, seconds))
    if response.is_error:
        return ProbeResult.failed(describe_http_error(response, url))
    try:
        data = response.json()
    except ValueError:
        data = None
    version = data.get("version") if isinstance(data, dict) else None
    if not isinstance(version, str) or not version:
        where = host_port(url)
        return ProbeResult.failed(
            Failure(
                f"{where} answered, but it doesn't look like Ollama.",
                f"Check the port: Ollama listens on {OLLAMA_PORT} unless OLLAMA_HOST says otherwise.",
                "not_ollama",
                {"where": where, "port": OLLAMA_PORT},
            )
        )
    return ProbeResult(online=True, version=version)


async def probe(http: httpx.AsyncClient, url: str, seconds: float) -> ProbeResult:
    """Ask the server for its version. Never takes much longer than `seconds`, never raises."""
    try:
        # httpx's own timeouts do not cover every wait (a slow name lookup, for
        # one): this deadline does, so one powered-off machine never holds up the rest.
        return await asyncio.wait_for(_probe(http, url, seconds), seconds + 0.25)
    except TimeoutError:
        return ProbeResult.failed(timeout_failure(url, seconds))
