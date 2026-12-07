from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app import __version__, main


def sent_json(route: respx.Route) -> Any:
    return json.loads(route.calls.last.request.content)


def ndjson(*events: dict[str, Any]) -> bytes:
    return b"".join(json.dumps(event).encode() + b"\n" for event in events)


def sse_events(text: str) -> list[Any]:
    """Data payloads of an SSE body; comments (heartbeats) are kept as strings."""
    events: list[Any] = []
    for block in text.split("\n\n"):
        block = block.strip()
        if not block:
            continue
        if block.startswith(":"):
            events.append(block)
            continue
        data = "".join(line[5:].strip() for line in block.splitlines() if line.startswith("data:"))
        events.append(json.loads(data))
    return events


def tag(name: str, modified_at: str, size: int, **details: Any) -> dict[str, Any]:
    return {
        "name": name,
        "model": name,
        "modified_at": modified_at,
        "size": size,
        "digest": f"sha256:{abs(hash(name)):x}",
        "details": {"format": "gguf", "family": "llama", "families": ["llama"], **details},
    }


# --- /api/health -----------------------------------------------------------


def test_health_when_connected(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/version").respond(json={"version": "0.40.19"})

    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {
        "connected": True,
        "ollama_url": "http://ollama.test:11434",
        "version": "0.40.19",
        "error": None,
        "app_version": __version__,
    }


@pytest.mark.parametrize(
    "failure",
    [httpx.ConnectError("Connection refused"), httpx.ConnectTimeout("no route"), httpx.ReadTimeout("slow")],
)
def test_health_never_fails_when_ollama_is_down(
    client: TestClient, ollama: respx.MockRouter, failure: Exception
) -> None:
    ollama.get("/api/version").mock(side_effect=failure)

    response = client.get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["connected"] is False
    assert body["version"] is None
    assert "http://ollama.test:11434" in body["error"]


def test_health_treats_an_ollama_error_as_disconnected(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/version").respond(500, text="internal error")

    body = client.get("/api/health").json()

    assert body["connected"] is False
    assert body["error"] == "internal error"


def test_health_hides_credentials_from_ollama_url(make_client: Any, ollama: respx.MockRouter) -> None:
    route = ollama.get("/api/version").respond(json={"version": "0.40.19"})
    client = make_client(ollama_url="http://admin:s3cret@ollama.test:11434")

    body = client.get("/api/health").json()

    assert body["connected"] is True
    assert body["ollama_url"] == "http://ollama.test:11434"
    assert "s3cret" not in json.dumps(body)
    assert route.calls.last.request.headers["authorization"].startswith("Basic ")


# --- errors ----------------------------------------------------------------


def test_unreachable_ollama_is_a_502(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/ps").mock(side_effect=httpx.ConnectError("Connection refused"))

    response = client.get("/api/ps")

    assert response.status_code == 502
    assert response.json()["detail"].startswith("Cannot reach Ollama at http://ollama.test:11434")


def test_slow_ollama_is_a_504(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/tags").mock(side_effect=httpx.ReadTimeout("timed out"))

    response = client.get("/api/models")

    assert response.status_code == 504
    assert "did not answer in time" in response.json()["detail"]


def test_ollama_server_errors_are_a_502(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/tags").respond(500, json={"error": "disk is full"})

    response = client.get("/api/models")

    assert response.status_code == 502
    assert response.json() == {"detail": "disk is full"}


# --- /api/ps and /api/unload -----------------------------------------------


def test_ps_reports_memory_split_and_keep_alive(client: TestClient, ollama: respx.MockRouter) -> None:
    now = datetime.now(timezone.utc)
    ollama.get("/api/ps").respond(
        json={
            "models": [
                {
                    "name": "qwen3:8b",
                    "model": "qwen3:8b",
                    "size": 6_000_000_000,
                    "size_vram": 6_000_000_000,
                    "details": {"family": "qwen3", "parameter_size": "8.2B", "quantization_level": "Q4_K_M"},
                    "expires_at": (now + timedelta(minutes=4)).isoformat(),
                    "context_length": 32768,
                },
                {
                    "name": "llama3.3:70b",
                    "model": "llama3.3:70b",
                    "size": 40_000_000_000,
                    "size_vram": 30_000_000_000,
                    # keep_alive: -1 shows up as a date centuries away
                    "expires_at": "2318-08-19T12:00:00.123456789+02:00",
                },
                {
                    "name": "smollm2:135m",
                    "model": "smollm2:135m",
                    "size": 1_000_000_000,
                    "size_vram": 0,
                    "expires_at": (now - timedelta(seconds=5)).isoformat(),
                },
            ]
        }
    )

    body = client.get("/api/ps").json()

    assert [m["name"] for m in body["models"]] == ["llama3.3:70b", "qwen3:8b", "smollm2:135m"]
    big, qwen, small = body["models"]
    assert qwen["vram_percent"] == 100.0
    assert qwen["size_ram"] == 0
    assert qwen["context_length"] == 32768
    assert qwen["quantization_level"] == "Q4_K_M"
    assert 230 < qwen["expires_in"] <= 240
    assert qwen["keep_alive_forever"] is False
    assert big["vram_percent"] == 75.0
    assert big["size_ram"] == 10_000_000_000
    assert big["keep_alive_forever"] is True
    assert big["expires_in"] is None
    assert small["vram_percent"] == 0.0
    assert small["expires_in"] < 0  # being unloaded
    assert body["total_size"] == 47_000_000_000
    assert body["total_vram"] == 36_000_000_000


def test_ps_with_nothing_loaded(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/ps").respond(json={"models": []})

    assert client.get("/api/ps").json() == {"models": [], "total_size": 0, "total_vram": 0}


def test_unload_sends_keep_alive_zero(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/generate").respond(json={"model": "qwen3:8b", "done": True, "done_reason": "unload"})

    response = client.post("/api/unload", json={"model": "qwen3:8b"})

    assert response.status_code == 200
    assert response.json() == {"status": "unloaded", "model": "qwen3:8b"}
    assert sent_json(route) == {"model": "qwen3:8b", "keep_alive": 0, "stream": False}


def test_unload_of_an_unknown_model_is_a_404(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/generate").respond(404, json={"error": "model 'nope' not found"})

    response = client.post("/api/unload", json={"model": "nope"})

    assert response.status_code == 404
    assert response.json() == {"detail": "model 'nope' not found"}


# --- /api/models -----------------------------------------------------------


def test_models_are_listed_newest_first(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/tags").respond(
        json={
            "models": [
                tag("llama3.2:1b", "2026-10-01T00:00:00Z", 1_300_000_000),
                # 09:00 UTC, written with an offset and nanoseconds as Go does
                tag(
                    "qwen3:8b",
                    "2026-11-01T10:00:00.123456789+01:00",
                    5_200_000_000,
                    family="qwen3",
                    families=["qwen3"],
                    parameter_size="8.2B",
                    quantization_level="Q4_K_M",
                ),
                tag("hf.co/unsloth/Qwen3-8B-GGUF:Q8_0", "2026-11-01T09:30:00Z", 8_700_000_000),
            ]
        }
    )

    body = client.get("/api/models").json()

    assert [m["name"] for m in body["models"]] == ["hf.co/unsloth/Qwen3-8B-GGUF:Q8_0", "qwen3:8b", "llama3.2:1b"]
    qwen = body["models"][1]
    assert qwen["family"] == "qwen3"
    assert qwen["parameter_size"] == "8.2B"
    assert qwen["quantization_level"] == "Q4_K_M"
    assert qwen["size"] == 5_200_000_000
    assert body["total_size"] == 15_200_000_000


SHOW_PARAMETERS = "\n".join(
    [
        "num_ctx                        4096",
        "repeat_penalty                 1",
        'stop                           "<|im_start|>"',
        'stop                           "<|im_end|>"',
        'stop                           "line\\nbreak \\"quoted\\""',
        "temperature                    0.6",
        "top_k                          20",
        "top_p                          0.95",
        "min_p                          1e-05",
    ]
)


def test_show_parses_the_parameters_block(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/show").respond(
        json={
            "modelfile": "FROM ...",
            "parameters": SHOW_PARAMETERS,
            "template": "{{ .Prompt }}",
            "system": "You are terse.",
            "details": {"family": "qwen3", "parameter_size": "8.2B", "quantization_level": "Q4_K_M", "format": "gguf"},
            "model_info": {
                "general.architecture": "qwen3",
                "general.parameter_count": 8_190_735_360,
                "qwen3.context_length": 40960,
            },
            "capabilities": ["completion", "tools", "thinking"],
            "modified_at": "2026-11-01T10:00:00+01:00",
        }
    )

    response = client.post("/api/models/show", json={"model": "qwen3:8b"})

    assert response.status_code == 200
    assert sent_json(route) == {"model": "qwen3:8b"}
    body = response.json()
    assert body["parameters"] == {
        "num_ctx": 4096,
        "repeat_penalty": 1,
        "stop": ["<|im_start|>", "<|im_end|>", 'line\nbreak "quoted"'],
        "temperature": 0.6,
        "top_k": 20,
        "top_p": 0.95,
        "min_p": 1e-05,
    }
    assert body["system"] == "You are terse."
    assert body["architecture"] == "qwen3"
    assert body["context_length"] == 40960
    assert body["parameter_count"] == 8_190_735_360
    assert body["capabilities"] == ["completion", "tools", "thinking"]
    assert body["quantization_level"] == "Q4_K_M"


def test_show_of_a_model_without_parameters(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/show").respond(json={"details": {"family": "llama"}, "model_info": {}})

    body = client.post("/api/models/show", json={"model": "plain:latest"}).json()

    assert body["parameters"] == {}
    assert body["system"] is None
    assert body["context_length"] is None


def test_show_of_an_unknown_model_is_a_404(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/show").respond(404, json={"error": "model 'nope' not found"})

    response = client.post("/api/models/show", json={"model": "nope"})

    assert response.status_code == 404
    assert response.json() == {"detail": "model 'nope' not found"}


# --- /api/models/tune ------------------------------------------------------


def test_tune_uses_the_json_create_api(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/create").respond(json={"status": "success"})

    response = client.post(
        "/api/models/tune",
        json={
            "model": "qwen3:8b",
            "name": "qwen3:8b-32k",
            "parameters": {"num_ctx": 32768, "temperature": 0.2, "top_p": 0.9, "num_gpu": None},
            "system": "Answer with code only.",
        },
    )

    assert response.status_code == 200
    assert response.json() == {"status": "created", "model": "qwen3:8b-32k"}
    payload = sent_json(route)
    assert payload == {
        "model": "qwen3:8b-32k",
        "from": "qwen3:8b",
        "parameters": {"num_ctx": 32768, "temperature": 0.2, "top_p": 0.9},
        "system": "Answer with code only.",
        "stream": False,
    }
    assert "modelfile" not in payload


def test_tune_can_overwrite_the_original_and_skips_blank_fields(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/create").respond(json={"status": "success"})

    response = client.post(
        "/api/models/tune",
        json={"model": "qwen3:8b", "name": "qwen3:8b", "parameters": {"num_gpu": -1}, "system": "   "},
    )

    assert response.status_code == 200
    assert sent_json(route) == {"model": "qwen3:8b", "from": "qwen3:8b", "parameters": {"num_gpu": -1}, "stream": False}


@pytest.mark.parametrize(
    "body",
    [
        {"model": "a:1", "name": "b:1", "parameters": {"top_p": 1.5}},
        {"model": "a:1", "name": "b:1", "parameters": {"temperature": -0.1}},
        {"model": "a:1", "name": "b:1", "parameters": {"num_ctx": 0}},
        {"model": "a:1", "name": "b:1", "parameters": {"mirostat": 2}},
        {"model": "a:1", "name": "has space"},
        {"model": "a:1", "name": ""},
        {"model": "a:1"},
    ],
)
def test_tune_rejects_invalid_requests(client: TestClient, ollama: respx.MockRouter, body: dict[str, Any]) -> None:
    route = ollama.post("/api/create")

    assert client.post("/api/models/tune", json=body).status_code == 422
    assert not route.called


def test_tune_passes_ollama_errors_through(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/create").respond(400, json={"error": "invalid model name"})

    response = client.post("/api/models/tune", json={"model": "a:1", "name": "b:1"})

    assert response.status_code == 400
    assert response.json() == {"detail": "invalid model name"}


@pytest.mark.parametrize("headers", [{"content-type": "text/plain"}, {}])
def test_actions_require_a_json_content_type(
    client: TestClient, ollama: respx.MockRouter, headers: dict[str, str]
) -> None:
    """Another site can POST text/plain or untyped bodies without a CORS preflight; they must not act."""
    route = ollama.post("/api/create")

    response = client.post("/api/models/tune", content=json.dumps({"model": "a:1", "name": "b:1"}), headers=headers)

    assert response.status_code == 422
    assert not route.called


# --- DELETE /api/models ----------------------------------------------------


def test_delete_sends_a_json_body(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.delete("/api/delete").respond(200)

    response = client.request("DELETE", "/api/models", json={"model": "qwen3:8b"})

    assert response.status_code == 200
    assert response.json() == {"status": "deleted", "model": "qwen3:8b"}
    assert sent_json(route) == {"model": "qwen3:8b"}


def test_delete_of_an_unknown_model_is_a_404(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.delete("/api/delete").respond(404, json={"error": "model 'nope' not found"})

    response = client.request("DELETE", "/api/models", json={"model": "nope"})

    assert response.status_code == 404
    assert response.json() == {"detail": "model 'nope' not found"}


# --- POST /api/models/pull -------------------------------------------------


def test_pull_streams_progress_as_sse(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/pull").respond(
        content=ndjson(
            {"status": "pulling manifest"},
            {"status": "pulling 6a0746a1ec1a", "digest": "sha256:6a07", "total": 1000, "completed": 500},
            {"status": "pulling 6a0746a1ec1a", "digest": "sha256:6a07", "total": 1000, "completed": 1000},
            {"status": "verifying sha256 digest"},
            {"status": "writing manifest"},
            {"status": "success"},
        )
    )

    with client.stream("POST", "/api/models/pull", json={"model": "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"}) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["x-accel-buffering"] == "no"
        assert response.headers["cache-control"] == "no-cache"
        events = sse_events(response.read().decode())

    assert sent_json(route) == {"model": "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M", "stream": True}
    assert events[0] == {"status": "pulling manifest"}
    assert events[2] == {"status": "pulling 6a0746a1ec1a", "digest": "sha256:6a07", "total": 1000, "completed": 1000}
    assert events[-1] == {"status": "success"}
    assert len(events) == 6


def test_pull_relays_errors_reported_mid_stream(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/pull").respond(
        content=ndjson({"status": "pulling manifest"}, {"error": "pull model manifest: file does not exist"})
    )

    events = sse_events(client.post("/api/models/pull", json={"model": "nope:1b"}).text)

    assert events == [{"status": "pulling manifest"}, {"error": "pull model manifest: file does not exist"}]


def test_pull_reports_a_stream_that_ends_before_success(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/pull").respond(content=ndjson({"status": "pulling manifest"}))

    events = sse_events(client.post("/api/models/pull", json={"model": "qwen3:8b"}).text)

    assert events[0] == {"status": "pulling manifest"}
    assert "error" in events[-1]


def test_pull_refused_before_streaming_is_plain_json(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/pull").respond(400, json={"error": "invalid model name"})

    response = client.post("/api/models/pull", json={"model": "bad::name"})

    assert response.status_code == 400
    assert response.json() == {"detail": "invalid model name"}


def test_pull_with_ollama_down_is_a_502(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/pull").mock(side_effect=httpx.ConnectError("Connection refused"))

    response = client.post("/api/models/pull", json={"model": "qwen3:8b"})

    assert response.status_code == 502


class SlowStream(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield b'{"status":"verifying sha256 digest"}\n'
        await asyncio.sleep(0.3)
        yield b'{"status":"success"}\n'


def test_pull_sends_heartbeats_while_ollama_is_quiet(
    client: TestClient, ollama: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "PULL_HEARTBEAT_SECONDS", 0.05)
    ollama.post("/api/pull").mock(return_value=httpx.Response(200, stream=SlowStream()))

    events = sse_events(client.post("/api/models/pull", json={"model": "qwen3:8b"}).text)

    assert ": keep-alive" in events
    assert events[0] == {"status": "verifying sha256 digest"}
    assert events[-1] == {"status": "success"}


class EndlessStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.closed = asyncio.Event()

    async def __aiter__(self) -> AsyncIterator[bytes]:
        while True:
            yield b'{"status":"pulling 6a07","total":100,"completed":1}\n'
            await asyncio.sleep(0.01)

    async def aclose(self) -> None:
        self.closed.set()


async def test_pull_events_close_the_ollama_stream_when_the_browser_leaves() -> None:
    """Starlette cancels the response when the client disconnects; Ollama must see the close."""
    stream = EndlessStream()
    events = main.pull_events(httpx.Response(200, stream=stream), "qwen3:8b")
    received: list[str] = []

    async def consume() -> None:
        async for event in events:
            received.append(event)

    task = asyncio.create_task(consume())
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert received
    assert stream.closed.is_set()


async def test_pull_events_close_the_ollama_stream_when_closed_early() -> None:
    stream = EndlessStream()
    events = main.pull_events(httpx.Response(200, stream=stream), "qwen3:8b")

    assert "pulling 6a07" in await anext(events)
    await events.aclose()

    assert stream.closed.is_set()


# --- UI and routing --------------------------------------------------------


def test_serves_the_built_ui_and_json_404s_for_the_api(make_client: Any, tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>LlamaBarn</title>")
    client = make_client(static_dir=dist)

    page = client.get("/")
    missing = client.get("/api/nope")

    assert page.status_code == 200
    assert "<title>LlamaBarn</title>" in page.text
    assert missing.status_code == 404
    assert missing.json() == {"detail": "Unknown API endpoint: /api/nope"}


def test_without_a_built_ui_the_root_explains_why(client: TestClient) -> None:
    response = client.get("/")

    assert response.status_code == 404
    assert "npm run build" in response.json()["detail"]
