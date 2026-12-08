from __future__ import annotations

import asyncio
import json
import time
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


# --- /api/health and the API reference -------------------------------------


@pytest.mark.parametrize("local_url", ["http://localhost:11434", "http://host.docker.internal:11434"])
def test_health_reports_the_app_without_calling_ollama(
    make_client: Any, ollama: respx.MockRouter, monkeypatch: pytest.MonkeyPatch, local_url: str
) -> None:
    monkeypatch.setattr(main, "detect_local_ollama_url", lambda: local_url)
    client = make_client()
    version = ollama.get("/api/version")

    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "app_version": __version__,
        "connections": 1,
        "local_ollama_url": local_url,
    }
    assert not version.called


def test_a_slow_name_lookup_does_not_hold_up_the_start(make_client: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    def slow() -> str:
        time.sleep(0.6)
        return "http://host.docker.internal:11434"

    monkeypatch.setattr(main, "DETECT_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(main, "detect_local_ollama_url", slow)

    started = time.monotonic()
    client = make_client()
    elapsed = time.monotonic() - started

    assert elapsed < 0.5
    assert client.get("/api/health").json()["local_ollama_url"] == "http://localhost:11434"


def test_api_reference_ends_with_a_way_back_to_the_dashboard(client: TestClient) -> None:
    page = client.get("/api/docs")

    assert page.status_code == 200
    assert page.headers["content-type"].startswith("text/html")
    assert '<a href="/">' in page.text
    assert page.text.index("Back to LlamaBarn") > page.text.index('id="swagger-ui"')
    assert page.text.rstrip().endswith("</html>")


# --- errors ----------------------------------------------------------------


def test_unreachable_ollama_is_a_502(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/ps").mock(side_effect=httpx.ConnectError("Connection refused"))

    response = client.get("/api/ps")

    assert response.status_code == 502
    assert response.json() == {
        "detail": "Cannot reach ollama.test: Connection refused by ollama.test:11434.",
        "code": "ollama_unreachable",
        "params": {
            "server": "ollama.test",
            "reason": "refused",
            "where": "ollama.test:11434",
            "port": 11434,
            "default_port": True,
        },
    }


def test_slow_ollama_is_a_504(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/tags").mock(side_effect=httpx.ReadTimeout("timed out"))

    response = client.get("/api/models")

    assert response.status_code == 504
    assert response.json() == {
        "detail": "Ollama on ollama.test did not answer in time.",
        "code": "ollama_timeout",
        "params": {"server": "ollama.test"},
    }


def test_ollama_server_errors_are_a_502(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/tags").respond(500, json={"error": "disk is full"})

    response = client.get("/api/models")

    assert response.status_code == 502
    assert response.json() == {"detail": "disk is full"}


def test_credentials_in_the_url_are_sent_but_never_shown(make_client: Any, ollama: respx.MockRouter) -> None:
    route = ollama.get("/api/tags").respond(json={"models": []})
    ollama.get("/api/ps").mock(side_effect=httpx.ConnectError("Connection refused"))
    client = make_client(ollama_url="http://admin:s3cret@ollama.test:11434")
    connection_id = client.get("/api/connections").json()["connections"][0]["id"]

    listed = client.get("/api/models", params={"connection_id": connection_id})
    failed = client.get("/api/ps", params={"connection_id": connection_id})

    assert listed.status_code == 200
    assert route.calls.last.request.headers["authorization"].startswith("Basic ")
    assert failed.status_code == 502
    assert "s3cret" not in failed.text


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


@pytest.mark.parametrize(
    ("keep_alive", "sent"),
    [
        ("5m", "5m"),
        ("1h30m", "1h30m"),
        # Ollama reads a string as a Go duration, which needs a unit: -1 goes as a number.
        ("-1", -1),
        (-1, -1),
        ("300", 300),
        (90, 90),
    ],
)
def test_load_asks_ollama_to_load_the_model(
    client: TestClient, ollama: respx.MockRouter, keep_alive: str | int, sent: str | int
) -> None:
    route = ollama.post("/api/generate").respond(json={"model": "qwen3:8b", "done": True, "done_reason": "load"})

    response = client.post("/api/load", json={"model": "qwen3:8b", "keep_alive": keep_alive})

    assert response.status_code == 200
    assert response.json() == {"status": "loaded", "model": "qwen3:8b"}
    assert sent_json(route) == {"model": "qwen3:8b", "keep_alive": sent, "stream": False}


def test_load_keeps_the_model_five_minutes_by_default(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/generate").respond(json={"done": True})

    assert client.post("/api/load", json={"model": "qwen3:8b"}).status_code == 200
    assert sent_json(route)["keep_alive"] == "5m"


def test_load_waits_long_for_big_models(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/generate").respond(json={"done": True})

    client.post("/api/load", json={"model": "qwen3:235b"})

    timeout = route.calls.last.request.extensions["timeout"]
    assert timeout["read"] >= 180
    assert timeout["connect"] <= 10


def test_load_of_an_embedding_model_uses_embed(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/generate").respond(400, json={"error": '"nomic-embed-text:latest" does not support generate'})
    embed = ollama.post("/api/embed").respond(json={"model": "nomic-embed-text:latest", "embeddings": []})

    response = client.post("/api/load", json={"model": "nomic-embed-text:latest", "keep_alive": "30m"})

    assert response.status_code == 200
    assert sent_json(embed) == {"model": "nomic-embed-text:latest", "keep_alive": "30m"}


@pytest.mark.parametrize("keep_alive", [0, "0", "0s", "0m0s", "soon", "5 minutes", "", True, 1.5])
def test_load_refuses_a_keep_alive_that_would_not_keep_the_model(
    client: TestClient, ollama: respx.MockRouter, keep_alive: Any
) -> None:
    route = ollama.post("/api/generate")

    response = client.post("/api/load", json={"model": "qwen3:8b", "keep_alive": keep_alive})

    assert response.status_code == 422
    assert not route.called


def test_load_passes_ollama_errors_through(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/generate").respond(500, json={"error": "model requires more system memory (24 GiB) than is available"})

    response = client.post("/api/load", json={"model": "qwen3:32b"})

    assert response.status_code == 502
    assert response.json() == {"detail": "model requires more system memory (24 GiB) than is available"}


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
    assert body["modelfile"] == "FROM ..."
    assert body["template"] == "{{ .Prompt }}"


def test_show_of_a_model_without_parameters(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/show").respond(json={"details": {"family": "llama"}, "model_info": {}})

    body = client.post("/api/models/show", json={"model": "plain:latest"}).json()

    assert body["parameters"] == {}
    assert body["system"] is None
    assert body["context_length"] is None
    assert body["layer_count"] is None
    assert body["head_count_kv"] is None
    assert body["modelfile"] is None
    assert body["template"] is None


def test_show_passes_the_modelfile_and_template_as_they_are(client: TestClient, ollama: respx.MockRouter) -> None:
    modelfile = '# Modelfile generated by "ollama show"\nFROM /models/blobs/sha256-1\nTEMPLATE """{{ .Prompt }}"""\nPARAMETER top_k 20\n'
    template = "{{- if .System }}<|im_start|>system\n{{ .System }}<|im_end|>\n{{ end }}"
    ollama.post("/api/show").respond(json={"modelfile": modelfile, "template": template, "details": {}})

    body = client.post("/api/models/show", json={"model": "qwen3:8b"}).json()

    assert body["modelfile"] == modelfile
    assert body["template"] == template


@pytest.mark.parametrize("value", ["", None, 42, ["FROM x"]])
def test_an_empty_or_odd_modelfile_is_none(client: TestClient, ollama: respx.MockRouter, value: Any) -> None:
    ollama.post("/api/show").respond(json={"modelfile": value, "template": value, "details": {}})

    body = client.post("/api/models/show", json={"model": "qwen3:8b"}).json()

    assert body["modelfile"] is None
    assert body["template"] is None


METADATA = ("layer_count", "head_count", "head_count_kv", "embedding_length", "key_length", "value_length")


def show_metadata(client: TestClient, ollama: respx.MockRouter, model_info: dict[str, Any]) -> dict[str, Any]:
    ollama.post("/api/show").respond(json={"details": {}, "model_info": model_info})
    body = client.post("/api/models/show", json={"model": "some:model"}).json()
    return {key: body[key] for key in METADATA}


def test_show_reads_layers_and_attention_from_the_metadata(client: TestClient, ollama: respx.MockRouter) -> None:
    metadata = show_metadata(
        client,
        ollama,
        {
            "general.architecture": "qwen3",
            "qwen3.block_count": 36,
            "qwen3.attention.head_count": 32,
            "qwen3.attention.head_count_kv": 8,
            "qwen3.embedding_length": 4096,
            "qwen3.attention.key_length": 128,
            "qwen3.attention.value_length": 128,
            # Keys of another architecture don't count.
            "llama.block_count": 80,
        },
    )

    assert metadata == {
        "layer_count": 36,
        "head_count": 32,
        "head_count_kv": 8,
        "embedding_length": 4096,
        "key_length": 128,
        "value_length": 128,
    }


def test_without_grouped_query_attention_every_head_has_its_keys(client: TestClient, ollama: respx.MockRouter) -> None:
    metadata = show_metadata(
        client,
        ollama,
        {
            "general.architecture": "llama",
            "llama.block_count": 32,
            "llama.attention.head_count": 32,
            "llama.embedding_length": 4096,
        },
    )

    assert metadata == {
        "layer_count": 32,
        "head_count": 32,
        "head_count_kv": 32,  # as llama.cpp reads a model without the key
        "embedding_length": 4096,
        "key_length": None,
        "value_length": None,
    }


@pytest.mark.parametrize("head_count_kv", [[0, 8, 0, 8], None, "8", True, 0, -4, 8.0])
def test_values_that_are_not_one_count_are_left_out(
    client: TestClient, ollama: respx.MockRouter, head_count_kv: Any
) -> None:
    metadata = show_metadata(
        client,
        ollama,
        {
            "general.architecture": "lfm2",
            "lfm2.block_count": 16,
            "lfm2.attention.head_count": 32,
            # Hybrid models list one value per layer (0 where a layer has no attention).
            "lfm2.attention.head_count_kv": head_count_kv,
            "lfm2.embedding_length": "2048",
        },
    )

    assert metadata["layer_count"] == 16
    assert metadata["head_count"] == 32
    assert metadata["head_count_kv"] is None
    assert metadata["embedding_length"] is None


def test_without_an_architecture_there_is_no_metadata(client: TestClient, ollama: respx.MockRouter) -> None:
    metadata = show_metadata(client, ollama, {"qwen3.block_count": 36, "qwen3.attention.head_count": 32})

    assert set(metadata.values()) == {None}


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


def test_tune_can_overwrite_the_original(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/create").respond(json={"status": "success"})

    response = client.post(
        "/api/models/tune", json={"model": "qwen3:8b", "name": "qwen3:8b", "parameters": {"num_gpu": -1}}
    )

    assert response.status_code == 200
    assert sent_json(route) == {"model": "qwen3:8b", "from": "qwen3:8b", "parameters": {"num_gpu": -1}, "stream": False}


@pytest.mark.parametrize(
    ("system", "sent"),
    [
        # Left out or null: the variant keeps the model's own system prompt.
        (None, None),
        ("Answer briefly.", "Answer briefly."),
        # Emptied: Ollama ignores "", so a blank prompt replaces the inherited one.
        ("", " "),
        ("  \n ", " "),
    ],
)
def test_tune_keeps_replaces_or_removes_the_system_prompt(
    client: TestClient, ollama: respx.MockRouter, system: str | None, sent: str | None
) -> None:
    route = ollama.post("/api/create").respond(json={"status": "success"})
    body: dict[str, Any] = {"model": "qwen3:8b", "name": "qwen3:8b-plain"}
    if system is not None:
        body["system"] = system

    assert client.post("/api/models/tune", json=body).status_code == 200

    payload = sent_json(route)
    assert payload.get("system") == sent
    assert ("system" in payload) is (sent is not None)


def test_tune_sends_min_p(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/create").respond(json={"status": "success"})

    response = client.post(
        "/api/models/tune",
        json={"model": "qwen3:8b", "name": "qwen3:8b-minp", "parameters": {"min_p": 0.05, "temperature": 1.0}},
    )

    assert response.status_code == 200
    assert sent_json(route)["parameters"] == {"min_p": 0.05, "temperature": 1.0}


def test_show_treats_a_blank_system_prompt_as_none(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/show").respond(json={"parameters": "", "system": " ", "details": {}})

    body = client.post("/api/models/show", json={"model": "qwen3:8b-plain"}).json()

    assert body["system"] is None


@pytest.mark.parametrize(
    "body",
    [
        {"model": "a:1", "name": "b:1", "parameters": {"top_p": 1.5}},
        {"model": "a:1", "name": "b:1", "parameters": {"temperature": -0.1}},
        {"model": "a:1", "name": "b:1", "parameters": {"num_ctx": 0}},
        {"model": "a:1", "name": "b:1", "parameters": {"min_p": 1.5}},
        {"model": "a:1", "name": "b:1", "parameters": {"min_p": -0.01}},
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


# --- POST /api/models/copy -------------------------------------------------


def test_copy_asks_ollama_for_a_copy(client: TestClient, ollama: respx.MockRouter) -> None:
    # Ollama answers a copy with an empty 200.
    route = ollama.post("/api/copy").respond(200)

    response = client.post("/api/models/copy", json={"source": " qwen3:8b ", "destination": "qwen3:8b-mine"})

    assert response.status_code == 200
    assert response.json() == {"status": "copied", "model": "qwen3:8b-mine"}
    assert sent_json(route) == {"source": "qwen3:8b", "destination": "qwen3:8b-mine"}


@pytest.mark.parametrize(("source", "destination"), [("qwen3:8b", "qwen3:8b"), ("llama3", "LLAMA3:latest")])
def test_a_copy_needs_another_name(
    client: TestClient, ollama: respx.MockRouter, source: str, destination: str
) -> None:
    route = ollama.post("/api/copy")

    response = client.post("/api/models/copy", json={"source": source, "destination": destination})

    assert response.status_code == 422
    assert response.json()["code"] == "copy_same_name"
    assert response.json()["params"] == {"model": destination}
    assert not route.called


@pytest.mark.parametrize(
    "body",
    [
        {"source": "qwen3:8b"},
        {"destination": "copy"},
        {"source": "qwen3:8b", "destination": "has space"},
        {"source": "qwen3:8b", "destination": ""},
        {"source": "qwen3:8b", "destination": "copy", "force": True},
    ],
)
def test_copy_rejects_invalid_requests(client: TestClient, ollama: respx.MockRouter, body: dict[str, Any]) -> None:
    route = ollama.post("/api/copy")

    assert client.post("/api/models/copy", json=body).status_code == 422
    assert not route.called


def test_copy_of_an_unknown_model_is_a_404(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.post("/api/copy").respond(404, json={"error": "model 'nope' not found"})

    response = client.post("/api/models/copy", json={"source": "nope", "destination": "nope-2"})

    assert response.status_code == 404
    assert response.json() == {"detail": "model 'nope' not found"}


def test_copy_needs_a_json_content_type(client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.post("/api/copy")

    response = client.post(
        "/api/models/copy",
        content=json.dumps({"source": "a:1", "destination": "b:1"}),
        headers={"content-type": "text/plain"},
    )

    assert response.status_code == 422
    assert not route.called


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
    assert missing.json() == {
        "detail": "Unknown API endpoint: /api/nope",
        "code": "unknown_endpoint",
        "params": {"path": "/api/nope"},
    }


def test_without_a_built_ui_the_root_explains_why(client: TestClient) -> None:
    response = client.get("/")

    assert response.status_code == 404
    assert "npm run build" in response.json()["detail"]
