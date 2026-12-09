"""Saved connections: normalization, connections.json, duplicates, seeding, tests and status checks."""

from __future__ import annotations

import asyncio
import errno
import json
import os
import re
import socket
import ssl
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
    normalize_ram,
    normalize_url,
    normalize_vram,
    redact_url,
)
from app.probe import describe_transport_error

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


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (24, 24.0),
        (7.5, 7.5),
        (23.96, 24.0),  # one decimal at most
        (0.1, 0.1),
        (4096, 4096.0),
        ("64", 64.0),
        (" 7,5 ", 7.5),  # a comma, as the form takes it
        ("15.62", 15.6),
        ("", None),
        ("   ", None),
        (None, None),
    ],
)
def test_memory_is_read_in_gb(raw: Any, expected: float | None) -> None:
    assert normalize_vram(raw) == expected
    assert normalize_ram(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        0,
        -8,
        0.04,  # 0.0 once rounded
        4096.1,
        5000,
        True,
        False,
        "lots",
        "24 GB",
        "1,024",  # a thousand, or one? Refused rather than guessed.
        "1e3",
        "nan",
        float("nan"),
        float("inf"),
        10**400,
        [24],
        {"gb": 24},
    ],
)
def test_memory_that_is_not_a_number_of_gb_is_refused(raw: Any) -> None:
    with pytest.raises(ValueError, match="a number from 0.1 to 4096") as vram:
        normalize_vram(raw)
    with pytest.raises(ValueError, match="Enter the RAM in GB") as ram:
        normalize_ram(raw)
    assert (vram.value.code, vram.value.params) == ("vram_invalid", {"max": 4096})
    assert (ram.value.code, ram.value.params) == ("ram_invalid", {"max": 4096})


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
            "vram_gb": 23.96,
            "ram_gb": "64",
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
        "vram_gb": 24.0,
        "ram_gb": 64.0,
    }
    assert saved_file(data_dir) == [created]
    # A URL can hold a user and password: only the user LlamaBarn runs as may read the file.
    assert stat.S_IMODE((data_dir / "connections.json").stat().st_mode) == 0o600
    assert [path.name for path in data_dir.iterdir()] == ["connections.json"]  # no temporary file left


def test_optional_fields_can_be_left_out(empty_client: TestClient) -> None:
    created = empty_client.post(
        "/api/connections", json=connection(color="", chat_url=" ", mac_address="", vram_gb="", ram_gb=None)
    ).json()

    assert created["color"] is None
    assert created["chat_url"] is None
    assert created["mac_address"] is None
    assert created["wol_broadcast"] is None
    assert created["vram_gb"] is None
    assert created["ram_gb"] is None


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

    # The memory of a server can be set, then left empty again.
    with_memory = empty_client.put(f"/api/connections/{created['id']}", json=connection(vram_gb=24, ram_gb=64))
    assert (with_memory.json()["vram_gb"], with_memory.json()["ram_gb"]) == (24.0, 64.0)
    cleared = empty_client.put(f"/api/connections/{created['id']}", json=connection(vram_gb=None, ram_gb=""))
    assert (cleared.json()["vram_gb"], cleared.json()["ram_gb"]) == (None, None)
    assert saved_file(data_dir) == [cleared.json()]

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
        assert response.json() == {
            "detail": "There is no connection with id nope.",
            "code": "connection_not_found",
            "params": {"id": "nope"},
        }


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
            "vram_gb": "lots",
            "ram_gb": 0,
        },
    )

    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "Check the highlighted fields."
    assert set(body["errors"]) == {
        "name",
        "url",
        "color",
        "chat_url",
        "mac_address",
        "wol_broadcast",
        "vram_gb",
        "ram_gb",
    }
    assert body["errors"]["mac_address"].startswith("Use six pairs of hex digits")
    # Each message also as a code, with the values it mentions, for the UI to translate.
    assert body["code"] == "invalid_connection"
    assert body["error_codes"] == {
        "name": {"code": "name_required", "params": {}},
        "url": {"code": "url_no_scheme", "params": {}},
        "color": {"code": "color_invalid", "params": {"colors": "orange, amber, lime, teal, sky, indigo, violet, pink"}},
        "chat_url": {"code": "chat_url_no_scheme", "params": {}},
        "mac_address": {"code": "mac_invalid", "params": {}},
        "wol_broadcast": {"code": "broadcast_invalid", "params": {}},
        "vram_gb": {"code": "vram_invalid", "params": {"max": 4096}},
        "ram_gb": {"code": "ram_invalid", "params": {"max": 4096}},
    }
    assert body["errors"]["vram_gb"].startswith("Enter the VRAM in GB")
    assert not (data_dir / "connections.json").exists()


@pytest.mark.parametrize(
    ("fields", "field", "code", "params"),
    [
        ({"name": "x" * 41}, "name", "name_too_long", {"max": 40}),
        ({"name": "GPU\u0007"}, "name", "name_invisible", {}),
        ({"url": ""}, "url", "url_required", {}),
        ({"url": "http://gpu lan:11434"}, "url", "url_spaces", {}),
        ({"url": "ftp://gpu.lan"}, "url", "url_bad_scheme", {}),
        ({"url": "http://:11434"}, "url", "url_no_host", {}),
        ({"url": "http://gpu.lan:99999"}, "url", "url_bad_port", {}),
        ({"url": "http://gpu.lan:11434/?x=1"}, "url", "url_query", {}),
        ({"url": "http://" + "a" * 2050}, "url", "url_too_long", {}),
        ({"chat_url": "http://"}, "chat_url", "chat_url_no_host", {}),
        ({"vram_gb": -24}, "vram_gb", "vram_invalid", {"max": 4096}),
        ({"vram_gb": True}, "vram_gb", "vram_invalid", {"max": 4096}),
        ({"ram_gb": 4097}, "ram_gb", "ram_invalid", {"max": 4096}),
        ({"ram_gb": "64 GB"}, "ram_gb", "ram_invalid", {"max": 4096}),
    ],
)
def test_each_problem_has_its_code(
    empty_client: TestClient, fields: dict[str, Any], field: str, code: str, params: dict[str, Any]
) -> None:
    response = empty_client.post("/api/connections", json=connection(**fields))

    assert response.status_code == 422
    assert response.json()["error_codes"] == {field: {"code": code, "params": params}}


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
    codes = response.json()["error_codes"]
    assert response.json()["code"] == "duplicate_connection"
    if "url" in fields:
        assert errors["url"] == "This server is already added as “GPU Server”."
        assert codes["url"] == {"code": "url_duplicate", "params": {"name": "GPU Server"}}
    if "name" in fields:
        assert errors["name"] == "There's already a server named “GPU Server”."
        assert codes["name"] == {"code": "name_duplicate", "params": {"name": "GPU Server"}}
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


# --- export and import ------------------------------------------------------------


def without_ids(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{key: value for key, value in item.items() if key != "id"} for item in items]


def test_export_is_a_file_to_download(client: TestClient) -> None:
    client.post("/api/connections", json=connection(mac_address="aa-bb-cc-dd-ee-ff"))

    response = client.get("/api/connections/export")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert re.fullmatch(
        r'attachment; filename="llamabarn-connections-\d{4}-\d{2}-\d{2}\.json"', response.headers["content-disposition"]
    )
    assert response.headers["cache-control"] == "no-store"
    # The format of connections.json, so either file can be imported.
    assert response.json() == client.get("/api/connections").json()


def test_an_export_can_be_imported_elsewhere(client: TestClient, make_client: MakeClient, tmp_path: Path) -> None:
    client.post(
        "/api/connections",
        json=connection(
            color="teal",
            chat_url="http://gpu.lan:3000/?models={model}",
            mac_address="aa-bb-cc-dd-ee-ff",
            wol_broadcast="192.168.1.255",
            vram_gb=24,
            ram_gb=64.5,
        ),
    )
    exported = client.get("/api/connections/export").json()
    assert (exported["connections"][1]["vram_gb"], exported["connections"][1]["ram_gb"]) == (24.0, 64.5)
    elsewhere = make_client(ollama_url=None, data_dir=tmp_path / "elsewhere")

    response = elsewhere.post("/api/connections/import", json=exported)

    assert response.status_code == 200
    body = response.json()
    assert without_ids(body["imported"]) == without_ids(exported["connections"])
    assert body["skipped"] == []
    assert body["connections"] == elsewhere.get("/api/connections").json()["connections"] == body["imported"]
    # Ids from another LlamaBarn mean nothing here: each import gets new ones.
    assert {c["id"] for c in body["imported"]}.isdisjoint(c["id"] for c in exported["connections"])
    assert saved_file(tmp_path / "elsewhere") == body["connections"]


def test_servers_already_saved_are_skipped(client: TestClient, data_dir: Path) -> None:
    exported = client.get("/api/connections/export").json()
    before = (data_dir / "connections.json").read_text()

    body = client.post("/api/connections/import", json=exported).json()

    assert body["imported"] == []
    assert body["skipped"] == [
        {
            "index": 0,
            "name": "ollama.test",
            "reason": "duplicate",
            "errors": {
                "url": "This server is already added as “ollama.test”.",
                "name": "There's already a server named “ollama.test”.",
            },
            "error_codes": {
                "url": {"code": "url_duplicate", "params": {"name": "ollama.test"}},
                "name": {"code": "name_duplicate", "params": {"name": "ollama.test"}},
            },
        }
    ]
    assert (data_dir / "connections.json").read_text() == before


def test_each_entry_is_checked_and_the_good_ones_imported(empty_client: TestClient, data_dir: Path) -> None:
    entries = [
        {"id": "old-1", "name": "GPU Server", "url": "HTTP://GPU.lan:11434/", "color": "TEAL", "notes": "ignored"},
        {"name": "Copy of GPU", "url": "http://gpu.lan:11434"},  # the same server as the first entry
        {"name": "Laptop", "url": "laptop.lan:11434"},  # no scheme
        {"name": 42, "url": "http://nas.lan:11434"},  # not a string
        "http://pi.lan:11434",  # not an object
        {"name": "gpu server", "url": "http://other.lan:11434"},  # the first entry's name
        {"name": "Mini", "url": "http://mini.lan:11434", "mac_address": "aa-bb-cc-dd-ee-ff", "vram_gb": 16},
        {"name": "Big", "url": "http://big.lan:11434", "ram_gb": "plenty"},
    ]

    response = empty_client.post("/api/connections/import", json={"connections": entries})

    assert response.status_code == 200
    body = response.json()
    assert [(c["name"], c["url"], c["color"], c["mac_address"], c["vram_gb"]) for c in body["imported"]] == [
        ("GPU Server", "http://gpu.lan:11434", "teal", None, None),
        ("Mini", "http://mini.lan:11434", None, "AA:BB:CC:DD:EE:FF", 16.0),
    ]
    assert body["imported"][0]["id"] != "old-1"
    assert [(s["index"], s["name"], s["reason"], s["error_codes"]) for s in body["skipped"]] == [
        (1, "Copy of GPU", "duplicate", {"url": {"code": "url_duplicate", "params": {"name": "GPU Server"}}}),
        (2, "Laptop", "invalid", {"url": {"code": "url_no_scheme", "params": {}}}),
        (3, None, "invalid", {"name": {"code": "invalid", "params": {}}}),
        (4, None, "invalid", {}),
        (5, "gpu server", "duplicate", {"name": {"code": "name_duplicate", "params": {"name": "GPU Server"}}}),
        (7, "Big", "invalid", {"ram_gb": {"code": "ram_invalid", "params": {"max": 4096}}}),
    ]
    assert body["skipped"][1]["errors"]["url"].startswith("Start the URL with http:// or https://")
    assert saved_file(data_dir) == body["connections"] == body["imported"]


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"connections": "http://gpu.lan:11434"},
        {"connections": [connection()] * 501},
        [connection()],
    ],
)
def test_import_needs_a_list_of_connections(empty_client: TestClient, data_dir: Path, body: Any) -> None:
    response = empty_client.post("/api/connections/import", json=body)

    assert response.status_code == 422
    assert not (data_dir / "connections.json").exists()


def test_an_import_that_cannot_be_saved_changes_nothing(empty_client: TestClient, data_dir: Path) -> None:
    data_dir.mkdir(parents=True)
    data_dir.chmod(0o500)
    try:
        response = empty_client.post("/api/connections/import", json={"connections": [connection()]})
    finally:
        data_dir.chmod(0o755)

    assert response.status_code == 500
    assert response.json()["code"] == "store_failed"
    assert empty_client.get("/api/connections").json() == {"connections": []}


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
            "vram_gb": None,
            "ram_gb": None,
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
    os.chmod(data_dir / "connections.json", 0o644)

    client = make_client(ollama_url=None)

    assert client.get("/api/connections").json() == {"connections": []}
    backup = data_dir / "connections.json.bak"
    assert backup.read_text() == "{not json"
    assert stat.S_IMODE(backup.stat().st_mode) == 0o600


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
    os.chmod(data_dir / "connections.json", 0o644)

    connections = make_client(ollama_url=None).get("/api/connections").json()["connections"]

    assert [(c["name"], c["url"]) for c in connections] == [("GPU", "http://gpu.lan:11434"), ("No id", "http://noid.lan:11434")]
    assert connections[0]["id"] == "a"
    assert connections[0]["mac_address"] == "AA:BB:CC:DD:EE:FF"
    assert connections[1]["id"]  # given one
    assert saved_file(data_dir) == connections
    assert (data_dir / "connections.json.bak").read_text() == original
    # Both may hold a password in a URL: readable by LlamaBarn's user only.
    assert stat.S_IMODE((data_dir / "connections.json").stat().st_mode) == 0o600
    assert stat.S_IMODE((data_dir / "connections.json.bak").stat().st_mode) == 0o600


def test_a_file_from_before_v1_2_1_is_read_as_it_is(make_client: MakeClient, data_dir: Path) -> None:
    data_dir.mkdir()
    # As v1.2.0 wrote it: no VRAM or RAM.
    original = json.dumps(
        {
            "connections": [
                {
                    "id": "a",
                    "name": "GPU Server",
                    "url": "http://gpu.lan:11434",
                    "color": "orange",
                    "chat_url": None,
                    "mac_address": "AA:BB:CC:DD:EE:FF",
                    "wol_broadcast": None,
                }
            ]
        }
    )
    (data_dir / "connections.json").write_text(original)

    connections = make_client(ollama_url=None).get("/api/connections").json()["connections"]

    assert [(c["id"], c["name"], c["vram_gb"], c["ram_gb"]) for c in connections] == [("a", "GPU Server", None, None)]
    # Nothing to fix: the file is left alone, with no .bak.
    assert (data_dir / "connections.json").read_text() == original
    assert not (data_dir / "connections.json.bak").exists()


def test_memory_is_read_back_from_the_file(make_client: MakeClient, data_dir: Path) -> None:
    data_dir.mkdir()
    entries = [
        {"id": "a", "name": "GPU Server", "url": "http://gpu.lan:11434", "vram_gb": 24, "ram_gb": 64.5},
        {"id": "b", "name": "Laptop", "url": "http://laptop.lan:11434", "vram_gb": None, "ram_gb": 16},
    ]
    (data_dir / "connections.json").write_text(json.dumps({"connections": entries}))

    connections = make_client(ollama_url=None).get("/api/connections").json()["connections"]

    assert [(c["vram_gb"], c["ram_gb"]) for c in connections] == [(24.0, 64.5), (None, 16.0)]
    assert not (data_dir / "connections.json.bak").exists()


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
    assert response.json()["code"] == "store_failed"
    assert response.json()["params"] == {"path": str(data_dir / "connections.json"), "reason": "Permission denied"}
    assert listed == {"connections": [created]}


# --- model routes need a connection --------------------------------------------------------


MODEL_ROUTES = [
    ("GET", "/api/ps", None),
    ("GET", "/api/models", None),
    ("POST", "/api/unload", {"model": "llama3"}),
    ("POST", "/api/load", {"model": "llama3"}),
    ("POST", "/api/models/show", {"model": "llama3"}),
    ("POST", "/api/models/tune", {"model": "llama3", "name": "llama3-tuned", "parameters": {"temperature": 0.2}}),
    ("DELETE", "/api/models", {"model": "llama3"}),
    ("POST", "/api/models/copy", {"source": "llama3", "destination": "llama3-copy"}),
    ("POST", "/api/models/pull", {"model": "llama3"}),
    ("GET", "/api/benchmarks", None),
    ("POST", "/api/models/benchmark", {"model": "llama3"}),
]


@pytest.mark.parametrize(("method", "path", "body"), MODEL_ROUTES)
def test_model_routes_without_any_connection_are_400(
    empty_client: TestClient, method: str, path: str, body: dict[str, Any] | None
) -> None:
    response = empty_client.request(method, path, json=body, params={"connection_id": "anything"})

    assert response.status_code == 400
    assert response.json()["detail"] == "No Ollama server is set up yet. Add a connection first."
    assert response.json()["code"] == "no_connections"


@pytest.mark.parametrize(("method", "path", "body"), MODEL_ROUTES)
def test_model_routes_need_a_known_connection(
    make_client: MakeClient, ollama: respx.MockRouter, method: str, path: str, body: dict[str, Any] | None
) -> None:
    client = make_client()

    missing = client.request(method, path, json=body)
    unknown = client.request(method, path, json=body, params={"connection_id": "nope"})

    assert missing.status_code == 400
    assert missing.json()["detail"] == "Choose an Ollama server: add ?connection_id=… to the request."
    assert missing.json()["code"] == "connection_required"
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
    assert response.json() == {
        "detail": "Ollama on GPU Server did not answer in time.",
        "code": "ollama_timeout",
        "params": {"server": "GPU Server"},
    }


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
    assert response.json() == {
        "ok": True,
        "url": OTHER_URL,
        "version": "0.13.1",
        "error": None,
        "hint": None,
        "error_code": None,
        "error_params": None,
    }
    assert empty_client.get("/api/connections").json() == {"connections": []}  # nothing saved


WHERE = "other.test:11434"


@pytest.mark.parametrize(
    ("url", "side_effect", "error", "hint", "code", "params"),
    [
        (
            OTHER_URL,
            refused,
            "Connection refused by other.test:11434.",
            "set OLLAMA_HOST=0.0.0.0 there",
            "refused",
            {"where": WHERE, "port": 11434, "default_port": True},
        ),
        (
            "http://other.test:8080",
            refused,
            "Connection refused by other.test:8080.",
            "Ollama's default port is 11434.",
            "refused",
            {"where": "other.test:8080", "port": 11434, "default_port": False},
        ),
        (
            OTHER_URL,
            unknown_host,
            "Can't find a host named other.test.",
            "use the IP address instead",
            "unknown_host",
            {"host": "other.test"},
        ),
        (
            OTHER_URL,
            httpx.ConnectTimeout("timed out"),
            "No answer from other.test:11434 within 0.5 s.",
            "Check that the machine is on",
            "no_answer",
            {"where": WHERE, "seconds": 0.5},
        ),
        (
            OTHER_URL,
            httpx.ReadTimeout("timed out"),
            "other.test:11434 accepted the connection but didn't answer within 0.5 s.",
            "busy",
            "slow_answer",
            {"where": WHERE, "seconds": 0.5},
        ),
    ],
)
def test_failures_are_explained(
    empty_client: TestClient,
    ollama: respx.MockRouter,
    url: str,
    side_effect: Any,
    error: str,
    hint: str,
    code: str,
    params: dict[str, Any],
) -> None:
    ollama.get(f"{url}/api/version").mock(side_effect=side_effect)

    result = empty_client.post("/api/connections/test", json={"url": url}).json()

    assert result["ok"] is False
    assert result["error"] == error
    assert hint in result["hint"]
    # The same, for the web UI to say in the reader's language.
    assert result["error_code"] == code
    assert result["error_params"] == params


def ssl_failure(request: httpx.Request) -> None:
    raise httpx.ConnectError("handshake failed", request=request) from ssl.SSLError(1, "WRONG_VERSION_NUMBER")


def unreachable(request: httpx.Request) -> None:
    raise httpx.ConnectError("unreachable", request=request) from OSError(errno.EHOSTUNREACH, "No route to host")


def odd_failure(request: httpx.Request) -> None:
    raise httpx.ConnectError("something odd", request=request)


@pytest.mark.parametrize(
    ("failure", "code", "params"),
    [
        (ssl_failure, "tls_failed", {"where": WHERE}),
        (unreachable, "unreachable", {"host": "other.test"}),
        (odd_failure, "connect_failed", {"where": WHERE, "detail": "something odd"}),
    ],
)
def test_rarer_failures_have_codes_too(
    failure: Callable[[httpx.Request], None], code: str, params: dict[str, Any]
) -> None:
    with pytest.raises(httpx.TransportError) as caught:
        failure(httpx.Request("GET", f"{OTHER_URL}/api/version"))

    result = describe_transport_error(caught.value, OTHER_URL, 0.5)

    assert result.code == code
    assert result.params == params


@pytest.mark.parametrize(
    ("response", "error", "code", "params"),
    [
        (
            httpx.Response(404, text="404 page not found"),
            "other.test:11434 answered, but not like Ollama: it has no /api/version.",
            "no_version_endpoint",
            {"where": WHERE},
        ),
        (
            httpx.Response(401),
            "other.test:11434 refused access (HTTP 401).",
            "access_denied",
            {"where": WHERE, "status": 401},
        ),
        (
            httpx.Response(200, html="<h1>Router</h1>"),
            "other.test:11434 answered, but it doesn't look like Ollama.",
            "not_ollama",
            {"where": WHERE, "port": 11434},
        ),
        (httpx.Response(503), "other.test:11434 answered HTTP 503.", "http_error", {"where": WHERE, "status": 503}),
    ],
)
def test_servers_that_are_not_ollama(
    empty_client: TestClient,
    ollama: respx.MockRouter,
    response: httpx.Response,
    error: str,
    code: str,
    params: dict[str, Any],
) -> None:
    ollama.get(f"{OTHER_URL}/api/version").mock(return_value=response)

    result = empty_client.post("/api/connections/test", json={"url": OTHER_URL}).json()

    assert result["ok"] is False
    assert result["error"] == error
    assert result["error_code"] == code
    assert result["error_params"] == params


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
    assert response.json()["error_codes"] == {"url": {"code": "url_no_scheme", "params": {}}}
    assert not ollama.calls


# --- status of every server ----------------------------------------------------------------------


def test_statuses_of_online_and_offline_servers(client: TestClient, ollama: respx.MockRouter) -> None:
    other = client.post("/api/connections", json=connection(name="Other", url=OTHER_URL)).json()
    ollama.get("/api/version").respond(json={"version": "0.13.1"})
    ollama.get(f"{OTHER_URL}/api/version").mock(side_effect=refused)

    statuses = client.get("/api/connections/status").json()["statuses"]

    assert statuses[0] == {
        "id": client.params["connection_id"],
        "online": True,
        "version": "0.13.1",
        "error": None,
        "hint": None,
        "error_code": None,
        "error_params": None,
    }
    assert statuses[1]["id"] == other["id"]
    assert statuses[1]["online"] is False
    assert statuses[1]["error"] == "Connection refused by other.test:11434."
    assert statuses[1]["error_code"] == "refused"
    assert statuses[1]["error_params"] == {"where": "other.test:11434", "port": 11434, "default_port": True}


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
