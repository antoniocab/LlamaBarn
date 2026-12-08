"""Saved connections: normalization, connections.json, duplicates, seeding, tests and status checks."""

from __future__ import annotations

import asyncio
import json
import os
import re
import socket
import stat
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.connections import (
    host_port,
    normalize_broadcast,
    normalize_chat_url,
    normalize_color,
    normalize_mac,
    normalize_name,
    normalize_url,
    redact_url,
)

OLLAMA_URL = "http://ollama.test:11434"  # what conftest seeds
OTHER_URL = "http://other.test:11434"

MakeClient = Callable[..., TestClient]


def connection(**fields: Any) -> dict[str, Any]:
    """A valid body for POST /api/connections."""
    return {"name": "GPU Server", "url": "http://gpu.lan:11434", **fields}


def saved_file(data_dir: Path) -> list[dict[str, Any]]:
    return json.loads((data_dir / "connections.json").read_text(encoding="utf-8"))["connections"]


# --- normalization -----------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("http://localhost:11434/", "http://localhost:11434"),
        ("  HTTP://Example.LAN:80/  ", "http://example.lan"),
        ("https://Ollama.Example.lan:443//", "https://ollama.example.lan"),
        ("http://192.168.1.50:11434", "http://192.168.1.50:11434"),
        ("https://ollama.lan:8443", "https://ollama.lan:8443"),
        ("http://[::1]:11434", "http://[::1]:11434"),
        ("http://[FE80::1]:80/", "http://[fe80::1]"),
        ("https://proxy.lan/ollama/", "https://proxy.lan/ollama"),
        ("http://Admin:S3cret@Ollama.lan:11434/", "http://Admin:S3cret@ollama.lan:11434"),
    ],
)
def test_urls_are_normalized(raw: str, expected: str) -> None:
    assert normalize_url(raw) == expected


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        ("", "Enter the URL of the Ollama server."),
        ("   ", "Enter the URL of the Ollama server."),
        ("http://gpu lan:11434", "A URL can't contain spaces."),
        ("192.168.1.50:11434", "Start the URL with http:// or https://"),
        ("javascript:alert(1)", "Start the URL with http:// or https://"),
        ("ftp://ollama.lan", "Only http:// and https:// URLs are supported."),
        ("file:///etc/passwd", "Only http:// and https:// URLs are supported."),
        ("http://", "Add the server's address"),
        ("http://:11434", "Add the server's address"),
        ("http://ollama.lan:port", "The port must be a number from 1 to 65535."),
        ("http://ollama.lan:0", "The port must be a number from 1 to 65535."),
        ("http://ollama.lan:70000", "The port must be a number from 1 to 65535."),
        ("http://ollama.lan:11434/?x=1", "Remove the ?… or #… part"),
        ("http://ollama.lan:11434/#top", "Remove the ?… or #… part"),
        ("http://" + "a" * 2100, "That URL is too long."),
    ],
)
def test_invalid_urls_are_explained(raw: str, message: str) -> None:
    with pytest.raises(ValueError, match="^" + re.escape(message)):
        normalize_url(raw)


def test_credentials_are_redacted() -> None:
    assert redact_url("http://user:pw@ollama.lan:11434/base") == "http://ollama.lan:11434/base"
    assert redact_url("http://user:pw@[::1]:11434") == "http://[::1]:11434"
    assert redact_url("http://ollama.lan:11434") == "http://ollama.lan:11434"


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("http://192.168.1.50:11434", "192.168.1.50:11434"),
        ("https://ollama.lan", "ollama.lan:443"),
        ("http://ollama.lan", "ollama.lan:80"),
        ("http://[::1]:11434", "[::1]:11434"),
        ("http://user:pw@gpu.lan:11434/ollama", "gpu.lan:11434"),
    ],
)
def test_short_host_for_people(url: str, expected: str) -> None:
    assert host_port(url) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("AA:BB:CC:DD:EE:FF", "AA:BB:CC:DD:EE:FF"),
        ("aa-bb-cc-dd-ee-ff", "AA:BB:CC:DD:EE:FF"),
        (" 01:23:45:67:89:ab ", "01:23:45:67:89:AB"),
        ("", None),
        (None, None),
    ],
)
def test_mac_addresses_are_normalized(raw: str | None, expected: str | None) -> None:
    assert normalize_mac(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "AA:BB:CC:DD:EE",
        "AA:BB:CC:DD:EE:FF:00",
        "AA:BB-CC:DD:EE:FF",
        "GG:BB:CC:DD:EE:FF",
        "AABBCCDDEEFF",
        "AA.BB.CC.DD.EE.FF",
        "A:BB:CC:DD:EE:FF",
    ],
)
def test_invalid_mac_addresses_are_refused(raw: str) -> None:
    with pytest.raises(ValueError, match="AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF"):
        normalize_mac(raw)


def test_broadcast_addresses() -> None:
    assert normalize_broadcast(" 192.168.1.255 ") == "192.168.1.255"
    assert normalize_broadcast("") is None
    for raw in ("999.1.1.1", "ff02::1", "broadcast", "192.168.1"):
        with pytest.raises(ValueError, match="IPv4 address"):
            normalize_broadcast(raw)


def test_names_colors_and_chat_urls() -> None:
    assert normalize_name("  GPU   Server ") == "GPU Server"
    assert normalize_color(" Teal ") == "teal"
    assert normalize_color("") is None
    # The chat URL is kept as typed: {model} and the app's own path stay as they are.
    assert normalize_chat_url(" http://Chat.lan:3000/?models={model} ") == "http://Chat.lan:3000/?models={model}"
    assert normalize_chat_url("") is None
    with pytest.raises(ValueError, match="Give the server a name."):
        normalize_name("   ")
    with pytest.raises(ValueError, match="40 characters"):
        normalize_name("x" * 41)
    with pytest.raises(ValueError, match="visible characters"):
        normalize_name("GPU\x00")
    with pytest.raises(ValueError, match="Pick one of these colors"):
        normalize_color("red")
    for raw in ("chat.lan:3000", "ftp://chat.lan", "http://"):
        with pytest.raises(ValueError):
            normalize_chat_url(raw)


# --- CRUD and connections.json -------------------------------------------------


def test_new_connection_is_normalized_and_saved(empty_client: TestClient, data_dir: Path) -> None:
    response = empty_client.post(
        "/api/connections",
        json={
            "name": "  GPU   Server ",
            "url": " HTTP://GPU.Lan:11434/ ",
            "color": "teal",
            "chat_url": "http://gpu.lan:3000/?models={model}",
            "mac_address": "aa-bb-cc-dd-ee-ff",
            "wol_broadcast": "192.168.1.255",
        },
    )

    assert response.status_code == 201
    created = response.json()
    assert created == {
        "id": created["id"],
        "name": "GPU Server",
        "url": "http://gpu.lan:11434",
        "color": "teal",
        "chat_url": "http://gpu.lan:3000/?models={model}",
        "mac_address": "AA:BB:CC:DD:EE:FF",
        "wol_broadcast": "192.168.1.255",
    }
    assert saved_file(data_dir) == [created]
    assert stat.S_IMODE((data_dir / "connections.json").stat().st_mode) == 0o644
    assert [path.name for path in data_dir.iterdir()] == ["connections.json"]  # no temporary file left


def test_optional_fields_can_be_left_out(empty_client: TestClient) -> None:
    created = empty_client.post("/api/connections", json=connection(color="", chat_url=" ", mac_address="")).json()

    assert created["color"] is None
    assert created["chat_url"] is None
    assert created["mac_address"] is None
    assert created["wol_broadcast"] is None


def test_connections_survive_a_restart(make_client: MakeClient, data_dir: Path) -> None:
    first = make_client(ollama_url=None)
    a = first.post("/api/connections", json=connection()).json()
    b = first.post("/api/connections", json=connection(name="Laptop", url="http://laptop.lan:11434")).json()

    again = make_client(ollama_url=None)

    assert again.get("/api/connections").json() == {"connections": [a, b]}
    assert again.get(f"/api/connections/{b['id']}").json() == b


def test_edit_and_delete_are_saved(empty_client: TestClient, data_dir: Path) -> None:
    created = empty_client.post("/api/connections", json=connection()).json()

    edited = empty_client.put(
        f"/api/connections/{created['id']}",
        json=connection(name="Big GPU", url="http://192.168.1.60:11434/", mac_address="AA:BB:CC:DD:EE:01"),
    )

    assert edited.status_code == 200
    assert edited.json()["id"] == created["id"]
    assert saved_file(data_dir) == [edited.json()]
    assert saved_file(data_dir)[0]["url"] == "http://192.168.1.60:11434"

    deleted = empty_client.delete(f"/api/connections/{created['id']}")

    assert deleted.json() == {"status": "deleted", "id": created["id"]}
    assert saved_file(data_dir) == []
    assert empty_client.get("/api/connections").json() == {"connections": []}


def test_unknown_connections_are_404(empty_client: TestClient) -> None:
    for response in (
        empty_client.get("/api/connections/nope"),
        empty_client.put("/api/connections/nope", json=connection()),
        # Existence is checked first: an invalid edit of a missing connection is still a 404.
        empty_client.put("/api/connections/nope", json={"name": "", "url": ""}),
        empty_client.delete("/api/connections/nope"),
        empty_client.get("/api/connections/nope/status"),
    ):
        assert response.status_code == 404
        assert response.json()["detail"] == "There is no connection with id nope."


def test_invalid_fields_are_reported_one_by_one(empty_client: TestClient, data_dir: Path) -> None:
    response = empty_client.post(
        "/api/connections",
        json={
            "name": " ",
            "url": "192.168.1.50:11434",
            "color": "red",
            "chat_url": "chat.lan",
            "mac_address": "AA:BB:CC",
            "wol_broadcast": "192.168.1",
        },
    )

    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "Check the highlighted fields."
    assert set(body["errors"]) == {"name", "url", "color", "chat_url", "mac_address", "wol_broadcast"}
    assert body["errors"]["mac_address"].startswith("Use six pairs of hex digits")
    assert not (data_dir / "connections.json").exists()


def test_unknown_fields_are_refused(empty_client: TestClient) -> None:
    response = empty_client.post("/api/connections", json=connection(id="mine", admin=True))

    assert response.status_code == 422


# --- duplicates ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "name", "fields"),
    [
        ("HTTP://GPU.LAN:11434/", "Other", {"url"}),
        ("http://gpu.lan:11434", "Other", {"url"}),
        ("http://admin:pw@gpu.lan:11434", "Other", {"url"}),  # same server, with credentials
        ("http://laptop.lan:11434", "gpu server", {"name"}),
        ("http://laptop.lan:11434", "  GPU   SERVER ", {"name"}),
        ("http://gpu.lan:11434/", "Gpu Server", {"url", "name"}),
    ],
)
def test_duplicates_are_refused_when_adding(
    empty_client: TestClient, data_dir: Path, url: str, name: str, fields: set[str]
) -> None:
    empty_client.post("/api/connections", json=connection())
    before = (data_dir / "connections.json").read_text()

    response = empty_client.post("/api/connections", json=connection(name=name, url=url))

    assert response.status_code == 409
    errors = response.json()["errors"]
    assert set(errors) == fields
    if "url" in fields:
        assert errors["url"] == "This server is already added as “GPU Server”."
    if "name" in fields:
        assert errors["name"] == "There's already a server named “GPU Server”."
    assert (data_dir / "connections.json").read_text() == before


def test_the_same_port_on_another_host_or_another_port_is_not_a_duplicate(empty_client: TestClient) -> None:
    empty_client.post("/api/connections", json=connection())

    assert empty_client.post("/api/connections", json=connection(name="B", url="http://gpu.lan:11435")).status_code == 201
    assert empty_client.post("/api/connections", json=connection(name="C", url="https://gpu.lan:11434")).status_code == 201


def test_duplicates_are_refused_when_editing(empty_client: TestClient, data_dir: Path) -> None:
    gpu = empty_client.post("/api/connections", json=connection()).json()
    laptop = empty_client.post("/api/connections", json=connection(name="Laptop", url="http://laptop.lan:11434")).json()
    before = (data_dir / "connections.json").read_text()

    same_url = empty_client.put(f"/api/connections/{laptop['id']}", json=connection(name="Laptop", url="http://GPU.lan:11434/"))
    same_name = empty_client.put(f"/api/connections/{laptop['id']}", json=connection(name="GPU SERVER", url=laptop["url"]))

    assert same_url.status_code == 409
    assert same_url.json()["errors"] == {"url": "This server is already added as “GPU Server”."}
    assert same_name.status_code == 409
    assert same_name.json()["errors"] == {"name": "There's already a server named “GPU Server”."}
    assert (data_dir / "connections.json").read_text() == before
    assert gpu in empty_client.get("/api/connections").json()["connections"]


def test_a_connection_is_not_its_own_duplicate(empty_client: TestClient) -> None:
    gpu = empty_client.post("/api/connections", json=connection()).json()

    # Same URL typed differently and the name in another case: still the same connection.
    response = empty_client.put(
        f"/api/connections/{gpu['id']}", json=connection(name="gpu server", url="HTTP://gpu.lan:11434/", color="pink")
    )

    assert response.status_code == 200
    assert response.json()["name"] == "gpu server"
    assert response.json()["color"] == "pink"


# --- seeding from OLLAMA_URL --------------------------------------------------------


def test_ollama_url_becomes_the_first_connection(make_client: MakeClient, data_dir: Path) -> None:
    client = make_client(chat_url="http://chat.lan:3000/?models={model}")

    connections = client.get("/api/connections").json()["connections"]

    assert connections == [
        {
            "id": connections[0]["id"],
            "name": "ollama.test",
            "url": OLLAMA_URL,
            "color": "orange",
            "chat_url": "http://chat.lan:3000/?models={model}",
            "mac_address": None,
            "wol_broadcast": None,
        }
    ]
    assert saved_file(data_dir) == connections


def test_ollama_url_is_never_added_twice(make_client: MakeClient) -> None:
    first = make_client().get("/api/connections").json()

    again = make_client().get("/api/connections").json()
    other_url = make_client(ollama_url="http://elsewhere.lan:11434").get("/api/connections").json()

    assert again == first
    assert other_url == first  # it only seeds an empty list


def test_ollama_url_without_a_scheme_and_on_this_machine(make_client: MakeClient) -> None:
    connections = make_client(ollama_url="localhost:11434").get("/api/connections").json()["connections"]

    assert [(c["name"], c["url"]) for c in connections] == [("Local Ollama", "http://localhost:11434")]


@pytest.mark.parametrize("content", ["", "  \n", '{"connections": []}', "[]"])
def test_an_empty_file_is_seeded(make_client: MakeClient, data_dir: Path, content: str) -> None:
    data_dir.mkdir()
    (data_dir / "connections.json").write_text(content)

    connections = make_client().get("/api/connections").json()["connections"]

    assert [c["url"] for c in connections] == [OLLAMA_URL]
    assert saved_file(data_dir) == connections


def test_bad_seed_values_are_ignored(make_client: MakeClient) -> None:
    assert make_client(ollama_url="ftp://ollama.lan").get("/api/connections").json() == {"connections": []}

    connections = make_client(chat_url="chat.lan:3000").get("/api/connections").json()["connections"]
    assert connections[0]["url"] == OLLAMA_URL
    assert connections[0]["chat_url"] is None


def test_without_ollama_url_there_is_nothing(empty_client: TestClient, data_dir: Path) -> None:
    assert empty_client.get("/api/connections").json() == {"connections": []}
    assert empty_client.get("/api/health").json()["connections"] == 0
    assert not (data_dir / "connections.json").exists()


# --- reading connections.json ----------------------------------------------------------


def test_a_corrupt_file_is_kept_aside(make_client: MakeClient, data_dir: Path) -> None:
    data_dir.mkdir()
    (data_dir / "connections.json").write_text("{not json")

    client = make_client(ollama_url=None)

    assert client.get("/api/connections").json() == {"connections": []}
    assert (data_dir / "connections.json.bak").read_text() == "{not json"


def test_unusable_entries_are_dropped_and_the_original_kept(make_client: MakeClient, data_dir: Path) -> None:
    data_dir.mkdir()
    original = json.dumps(
        [
            {"id": "a", "name": "GPU", "url": "http://GPU.lan:11434/", "mac_address": "aa-bb-cc-dd-ee-ff"},
            {"id": "b", "name": "Broken", "url": "gpu.lan"},
            {"id": "c", "name": "gpu", "url": "http://other.lan:11434"},  # same name as "a"
            {"name": "No id", "url": "http://noid.lan:11434"},
            "not an object",
        ]
    )
    (data_dir / "connections.json").write_text(original)

    connections = make_client(ollama_url=None).get("/api/connections").json()["connections"]

    assert [(c["name"], c["url"]) for c in connections] == [("GPU", "http://gpu.lan:11434"), ("No id", "http://noid.lan:11434")]
    assert connections[0]["id"] == "a"
    assert connections[0]["mac_address"] == "AA:BB:CC:DD:EE:FF"
    assert connections[1]["id"]  # given one
    assert saved_file(data_dir) == connections
    assert (data_dir / "connections.json.bak").read_text() == original


@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root can write anywhere")
def test_a_failed_save_changes_nothing(empty_client: TestClient, data_dir: Path) -> None:
    created = empty_client.post("/api/connections", json=connection()).json()
    data_dir.chmod(0o500)
    try:
        response = empty_client.post("/api/connections", json=connection(name="Laptop", url="http://laptop.lan:11434"))
        listed = empty_client.get("/api/connections").json()
    finally:
        data_dir.chmod(0o755)

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Couldn't save")
    assert listed == {"connections": [created]}


# --- model routes need a connection --------------------------------------------------------


MODEL_ROUTES = [
    ("GET", "/api/ps", None),
    ("GET", "/api/models", None),
    ("POST", "/api/unload", {"model": "llama3"}),
    ("POST", "/api/models/show", {"model": "llama3"}),
    ("POST", "/api/models/tune", {"model": "llama3", "name": "llama3-tuned", "parameters": {"temperature": 0.2}}),
    ("DELETE", "/api/models", {"model": "llama3"}),
    ("POST", "/api/models/pull", {"model": "llama3"}),
]


@pytest.mark.parametrize(("method", "path", "body"), MODEL_ROUTES)
def test_model_routes_without_any_connection_are_400(
    empty_client: TestClient, method: str, path: str, body: dict[str, Any] | None
) -> None:
    response = empty_client.request(method, path, json=body, params={"connection_id": "anything"})

    assert response.status_code == 400
    assert response.json()["detail"] == "No Ollama server is set up yet. Add a connection first."


@pytest.mark.parametrize(("method", "path", "body"), MODEL_ROUTES)
def test_model_routes_need_a_known_connection(
    make_client: MakeClient, ollama: respx.MockRouter, method: str, path: str, body: dict[str, Any] | None
) -> None:
    client = make_client()

    missing = client.request(method, path, json=body)
    unknown = client.request(method, path, json=body, params={"connection_id": "nope"})

    assert missing.status_code == 400
    assert missing.json()["detail"] == "Choose an Ollama server: add ?connection_id=… to the request."
    assert unknown.status_code == 404
    assert unknown.json()["detail"] == "There is no connection with id nope."
    assert not ollama.calls


def test_each_request_goes_to_the_chosen_server(client: TestClient, ollama: respx.MockRouter) -> None:
    other = client.post("/api/connections", json=connection(name="Other", url=OTHER_URL)).json()
    first = ollama.get("/api/tags").respond(json={"models": [{"name": "on-first"}]})
    second = ollama.get(f"{OTHER_URL}/api/tags").respond(json={"models": [{"name": "on-other"}]})

    on_other = client.get("/api/models", params={"connection_id": other["id"]}).json()
    on_first = client.get("/api/models").json()

    assert [m["name"] for m in on_other["models"]] == ["on-other"]
    assert [m["name"] for m in on_first["models"]] == ["on-first"]
    assert first.call_count == 1
    assert second.call_count == 1


def test_errors_name_the_server(client: TestClient, ollama: respx.MockRouter) -> None:
    other = client.post("/api/connections", json=connection(name="GPU Server", url=OTHER_URL)).json()
    ollama.get(f"{OTHER_URL}/api/tags").mock(side_effect=httpx.ReadTimeout("timed out"))

    response = client.get("/api/models", params={"connection_id": other["id"]})

    assert response.status_code == 504
    assert response.json()["detail"] == "Ollama on GPU Server did not answer in time."


# --- POST /api/connections/test ---------------------------------------------------------------


# respx replaces an exception's __cause__ with its own wrapper, so these carry the
# messages httpx gives on Linux (as in the Docker image). The closed-port test
# below goes through a real socket instead.
def refused(request: httpx.Request) -> None:
    raise httpx.ConnectError("[Errno 111] Connection refused", request=request)


def unknown_host(request: httpx.Request) -> None:
    raise httpx.ConnectError("[Errno -2] Name or service not known", request=request)


def test_a_working_server_reports_its_version(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get(f"{OTHER_URL}/api/version").respond(json={"version": "0.13.1"})

    response = empty_client.post("/api/connections/test", json={"url": " HTTP://Other.Test:11434/ "})

    assert response.status_code == 200
    assert response.json() == {"ok": True, "url": OTHER_URL, "version": "0.13.1", "error": None, "hint": None}
    assert empty_client.get("/api/connections").json() == {"connections": []}  # nothing saved


@pytest.mark.parametrize(
    ("url", "side_effect", "error", "hint"),
    [
        (OTHER_URL, refused, "Connection refused by other.test:11434.", "set OLLAMA_HOST=0.0.0.0 there"),
        ("http://other.test:8080", refused, "Connection refused by other.test:8080.", "Ollama's default port is 11434."),
        (OTHER_URL, unknown_host, "Can't find a host named other.test.", "use the IP address instead"),
        (OTHER_URL, httpx.ConnectTimeout("timed out"), "No answer from other.test:11434 within 0.5 s.", "Check that the machine is on"),
        (OTHER_URL, httpx.ReadTimeout("timed out"), "other.test:11434 accepted the connection but didn't answer within 0.5 s.", "busy"),
    ],
)
def test_failures_are_explained(
    empty_client: TestClient, ollama: respx.MockRouter, url: str, side_effect: Any, error: str, hint: str
) -> None:
    ollama.get(f"{url}/api/version").mock(side_effect=side_effect)

    result = empty_client.post("/api/connections/test", json={"url": url}).json()

    assert result["ok"] is False
    assert result["error"] == error
    assert hint in result["hint"]


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(404, text="404 page not found"), "other.test:11434 answered, but not like Ollama: it has no /api/version."),
        (httpx.Response(401), "other.test:11434 refused access (HTTP 401)."),
        (httpx.Response(200, html="<h1>Router</h1>"), "other.test:11434 answered, but it doesn't look like Ollama."),
        (httpx.Response(503), "other.test:11434 answered HTTP 503."),
    ],
)
def test_servers_that_are_not_ollama(
    empty_client: TestClient, ollama: respx.MockRouter, response: httpx.Response, error: str
) -> None:
    ollama.get(f"{OTHER_URL}/api/version").mock(return_value=response)

    result = empty_client.post("/api/connections/test", json={"url": OTHER_URL}).json()

    assert result["ok"] is False
    assert result["error"] == error


def test_a_real_closed_port_is_refused(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    ollama.get(f"{url}/api/version").pass_through()

    result = empty_client.post("/api/connections/test", json={"url": url}).json()

    assert result["ok"] is False
    assert result["error"] == f"Connection refused by 127.0.0.1:{port}."
    assert "OLLAMA_HOST=0.0.0.0" in result["hint"]


def test_an_invalid_url_is_not_tested(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    response = empty_client.post("/api/connections/test", json={"url": "192.168.1.50:11434"})

    assert response.status_code == 422
    assert response.json()["errors"]["url"].startswith("Start the URL with http:// or https://")
    assert not ollama.calls


# --- status of every server ----------------------------------------------------------------------


def test_statuses_of_online_and_offline_servers(client: TestClient, ollama: respx.MockRouter) -> None:
    other = client.post("/api/connections", json=connection(name="Other", url=OTHER_URL)).json()
    ollama.get("/api/version").respond(json={"version": "0.13.1"})
    ollama.get(f"{OTHER_URL}/api/version").mock(side_effect=refused)

    statuses = client.get("/api/connections/status").json()["statuses"]

    assert statuses[0] == {"id": client.params["connection_id"], "online": True, "version": "0.13.1", "error": None, "hint": None}
    assert statuses[1]["id"] == other["id"]
    assert statuses[1]["online"] is False
    assert statuses[1]["error"] == "Connection refused by other.test:11434."


def test_powered_off_servers_do_not_hold_up_the_others(make_client: MakeClient, ollama: respx.MockRouter) -> None:
    client = make_client(health_timeout=0.4)
    hosts = [f"http://off{i}.test:11434" for i in range(3)]
    for index, url in enumerate(hosts):
        client.post("/api/connections", json=connection(name=f"Off {index}", url=url))

    async def never_answers(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30)
        return httpx.Response(200, json={"version": "late"})

    ollama.get("/api/version").respond(json={"version": "0.13.1"})
    for url in hosts:
        ollama.get(f"{url}/api/version").mock(side_effect=never_answers)

    started = time.monotonic()
    statuses = client.get("/api/connections/status").json()["statuses"]
    elapsed = time.monotonic() - started

    assert elapsed < 1.5  # checked in parallel, each cut off after ~0.4 s
    assert [s["online"] for s in statuses] == [True, False, False, False]
    assert statuses[1]["error"] == "No answer from off0.test:11434 within 0.4 s."


def test_status_of_one_server(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/version").respond(json={"version": "0.13.1"})

    response = client.get(f"/api/connections/{client.params['connection_id']}/status")

    assert response.json()["online"] is True
    assert response.json()["version"] == "0.13.1"


def test_no_statuses_without_connections(empty_client: TestClient) -> None:
    assert empty_client.get("/api/connections/status").json() == {"statuses": []}
