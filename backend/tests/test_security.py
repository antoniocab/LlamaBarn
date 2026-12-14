import json
from pathlib import Path

import pytest
import respx
from fastapi.testclient import TestClient

from app.connections import ConnectionStore

SERVER = {"name": "GPU", "url": "http://alice:secret@ollama.test:11434", "chat_url": "https://bob:secret@chat.test/"}
PUBLIC = {"name": "GPU", "url": "http://ollama.test:11434", "chat_url": "https://chat.test/"}


def test_credentials_stay_in_storage(empty_client: TestClient, data_dir: Path) -> None:
    client = empty_client
    created = client.post("/api/connections", json=SERVER)
    path = "/api/connections/" + created.json()["id"]
    for response in (created, client.get(path), client.get("/api/connections"), client.get("/api/connections/export")):
        assert response.is_success
        assert "secret" not in response.text and "alice" not in response.text and "bob" not in response.text
        assert response.headers["cache-control"] == "no-store"
    assert created.json()["chat_url"] == PUBLIC["chat_url"]

    def saved():
        return json.loads((data_dir / "connections.json").read_text())["connections"][0]

    edit = client.put(path, json={**PUBLIC, "name": "Renamed"})
    assert edit.is_success and "secret" not in edit.text
    assert saved()["url"] == SERVER["url"] and saved()["chat_url"] == SERVER["chat_url"]
    assert client.put(path, json={**PUBLIC, "url": "https://ollama.test:11434"}).is_success
    assert saved()["url"] == "https://ollama.test:11434"
    assert client.put(path, json=SERVER).is_success
    assert client.put(path + "?clear_credentials=true", json=PUBLIC).is_success
    assert saved()["url"] == PUBLIC["url"] and saved()["chat_url"] == PUBLIC["chat_url"]


def test_import_and_test_connection(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    imported = empty_client.post("/api/connections/import", json={"connections": [SERVER]})
    assert "secret" not in imported.text
    connection = imported.json()["imported"][0]
    route = ollama.get("/api/version").respond(json={"version": "1.0"})
    for url in (SERVER["url"], PUBLIC["url"]):
        response = empty_client.post("/api/connections/test", json={"url": url, "connection_id": connection["id"]})
        assert response.json()["ok"] and "secret" not in response.text
        assert not route.calls.last.request.url.userinfo
        assert route.calls.last.request.headers["authorization"].startswith("Basic ")
    other = ollama.get("/other/api/version").respond(json={"version": "1.0"})
    empty_client.post("/api/connections/test", json={"url": PUBLIC["url"] + "/other", "connection_id": connection["id"]})
    assert "authorization" not in other.calls.last.request.headers


def test_invalid_input_is_private(empty_client: TestClient, tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    invalid = empty_client.post("/api/connections/import", json={"connections": SERVER})
    assert invalid.status_code == 422 and "secret" not in invalid.text
    store = ConnectionStore(tmp_path / "connections.json")
    store.seed("http://user:secret@host:bad")
    store.seed("http://host", "http://user:secret@host:bad")
    assert "secret" not in caplog.text


def test_existing_permissions(tmp_path: Path) -> None:
    paths = [tmp_path / "connections.json", tmp_path / "connections.json.bak"]
    for path in paths:
        path.write_text("[]")
        path.chmod(0o644)
    ConnectionStore(paths[0]).load()
    assert all(path.stat().st_mode & 0o777 == 0o600 for path in paths)


def test_browser_protection(empty_client: TestClient) -> None:
    for headers in ({"Origin": "https://other.test"}, {"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": "same-site"}):
        assert empty_client.post("/api/connections", json=SERVER, headers=headers).status_code == 403
    response = empty_client.post("/api/connections", json=SERVER, headers={"Origin": "http://testserver"})
    assert response.status_code == 201
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_password_protects_dashboard_and_api(make_client, tmp_path: Path) -> None:
    ui = tmp_path / "ui"
    ui.mkdir()
    (ui / "index.html").write_text("Private dashboard")
    client = make_client(password="private:phrase", static_dir=ui)
    for path in ("/", "/api/health", "/api/docs", "/api/openapi.json", "/api/connections/export", "/api/models"):
        denied = client.get(path)
        assert denied.status_code == 401
        assert denied.headers["www-authenticate"].startswith("Basic ")
        assert denied.headers["cache-control"] == "no-store"
        assert "private" not in denied.text.lower()
    for header in ("Bearer abc", "Basic %%%", "Basic ÿ".encode("latin-1")):
        assert client.get("/", headers={"Authorization": header}).status_code == 401
    for auth in (("admin", "incorrect"), ("other", "private:phrase")):
        assert client.get("/api/connections", auth=auth).status_code == 401
    assert client.post("/api/models/pull", json={}).status_code == 401
    assert client.delete("/api/models").status_code == 401
    assert client.post("/api/connections", json=SERVER).status_code == 401
    assert client.get("/healthz").status_code == 204
    assert client.get("/healthz").content == b""
    assert client.post("/healthz").status_code == 401
    client.auth = ("admin", "private:phrase")
    assert client.get("/").text == "Private dashboard"
    assert client.get("/api/health").json()["connections"] == 1
    assert client.post("/api/connections", json=SERVER, headers={"Origin": "https://other.test"}).status_code == 403
    assert client.post("/api/connections", json={**SERVER, "url": "http://other.test"}).status_code == 201


def test_password_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.config import Settings

    monkeypatch.setenv("LLAMABARN_PASSWORD", "")
    assert Settings.from_env().password is None
    monkeypatch.setenv("LLAMABARN_PASSWORD", "private:phrase")
    settings = Settings.from_env()
    assert settings.password == "private:phrase"
    assert "private:phrase" not in repr(settings)
    monkeypatch.setenv("LLAMABARN_PASSWORD", "   ")
    with pytest.raises(ValueError):
        Settings.from_env()
