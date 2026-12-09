"""One-click benchmarks: the request to Ollama, the speeds it gives, and benchmarks.json."""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app import storage
from app.benchmarks import BENCHMARK_PROMPT, BenchmarkStore, measure, model_key
from app.schemas import Benchmark
from app.storage import StoreError, write_json_atomically

OTHER_URL = "http://other.test:11434"

# What Ollama answers to a generate request without streaming (durations in nanoseconds).
GENERATED: dict[str, Any] = {
    "model": "qwen3:8b",
    "created_at": "2026-12-08T10:00:00Z",
    "response": "One, two, three, four",
    "done": True,
    "done_reason": "length",
    "total_duration": 2_350_000_000,
    "load_duration": 1_200_000_000,
    "prompt_eval_count": 26,
    "prompt_eval_duration": 50_000_000,
    "eval_count": 64,
    "eval_duration": 1_000_000_000,
}


def sent_json(route: respx.Route) -> Any:
    return json.loads(route.calls.last.request.content)


def saved(data_dir: Path) -> list[dict[str, Any]]:
    return json.loads((data_dir / "benchmarks.json").read_text())["benchmarks"]


@pytest.fixture
def nothing_loaded(ollama: respx.MockRouter) -> respx.Route:
    return ollama.get("/api/ps").respond(json={"models": []})


def test_a_benchmark_measures_the_speeds_and_saves_them(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    generate = ollama.post("/api/generate").respond(json=GENERATED)
    before = datetime.now(timezone.utc).replace(microsecond=0)

    response = client.post("/api/models/benchmark", json={"model": "qwen3:8b"})

    assert response.status_code == 200
    result = response.json()
    measured_at = result.pop("measured_at")
    assert result == {
        "connection_id": client.params["connection_id"],
        "model": "qwen3:8b",
        "gen_tok_s": 64.0,  # 64 tokens in 1 s
        "prompt_tok_s": 520.0,  # 26 tokens in 50 ms
        "load_ms": 1200.0,
        "eval_count": 64,
        "total_ms": 2350.0,
    }
    assert measured_at.endswith("Z")
    assert before <= datetime.fromisoformat(measured_at) <= datetime.now(timezone.utc)
    assert generate.call_count == 1
    assert saved(data_dir) == [response.json()]
    assert client.get("/api/benchmarks").json() == {"benchmarks": [response.json()]}


def test_the_prompt_is_short_fixed_and_deterministic(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    generate = ollama.post("/api/generate").respond(json=GENERATED)

    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})
    first = sent_json(generate)
    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})
    second = sent_json(generate)

    for sent in (first, second):
        assert sent.keys() == {"model", "prompt", "stream", "options"}
        assert sent["model"] == "qwen3:8b"
        assert sent["stream"] is False
        assert sent["options"] == {"temperature": 0, "num_predict": 64}
        assert sent["prompt"].endswith(BENCHMARK_PROMPT)
        assert len(sent["prompt"]) < 120
    # Ollama reuses what it read of the last prompt: a mark that changes makes it read the prompt again.
    assert first["prompt"] != second["prompt"]
    timeout = generate.calls.last.request.extensions["timeout"]
    assert timeout["read"] == 180
    assert timeout["connect"] <= 10


def test_a_pinned_model_stays_pinned(client: TestClient, ollama: respx.MockRouter) -> None:
    # keep_alive: -1 shows up as a date centuries away; each request sets keep_alive anew.
    ollama.get("/api/ps").respond(
        json={"models": [{"name": "qwen3:8b", "size": 6, "size_vram": 6, "expires_at": "2318-08-19T12:00:00Z"}]}
    )
    generate = ollama.post("/api/generate").respond(json=GENERATED)

    client.post("/api/models/benchmark", json={"model": "Qwen3:8B"})

    assert sent_json(generate)["keep_alive"] == -1


def test_a_loaded_model_keeps_the_time_it_had_left(client: TestClient, ollama: respx.MockRouter) -> None:
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=50)
    ollama.get("/api/ps").respond(
        json={
            "models": [
                {"name": "llama3:latest", "size": 6, "size_vram": 6, "expires_at": "2318-08-19T12:00:00Z"},
                {"name": "qwen3:8b", "size": 6, "size_vram": 6, "expires_at": expires_at.isoformat()},
            ]
        }
    )
    generate = ollama.post("/api/generate").respond(json=GENERATED)

    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})

    assert 2990 <= sent_json(generate)["keep_alive"] <= 3000


def test_a_model_that_is_not_loaded_gets_the_server_default(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    generate = ollama.post("/api/generate").respond(json=GENERATED)

    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})

    assert "keep_alive" not in sent_json(generate)


def test_without_prompt_timings_only_the_generation_speed_is_known(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    answer = {key: value for key, value in GENERATED.items() if not key.startswith("prompt_eval")}
    ollama.post("/api/generate").respond(json={**answer, "load_duration": 0})

    result = client.post("/api/models/benchmark", json={"model": "qwen3:8b"}).json()

    assert result["prompt_tok_s"] is None
    assert result["gen_tok_s"] == 64.0
    assert result["load_ms"] == 0.0


def test_a_new_benchmark_replaces_the_last_one(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").mock(
        side_effect=[
            httpx.Response(200, json=GENERATED),
            httpx.Response(200, json={**GENERATED, "eval_duration": 800_000_000}),
        ]
    )

    client.post("/api/models/benchmark", json={"model": "qwen3"})
    second = client.post("/api/models/benchmark", json={"model": "qwen3:latest"}).json()

    assert second["gen_tok_s"] == 80.0
    assert client.get("/api/benchmarks").json() == {"benchmarks": [second]}
    assert saved(data_dir) == [second]


def test_benchmarks_survive_a_restart(make_client: Any, ollama: respx.MockRouter, data_dir: Path) -> None:
    ollama.get("/api/ps").respond(json={"models": []})
    ollama.post("/api/generate").respond(json=GENERATED)
    first = make_client()
    connection_id = first.get("/api/connections").json()["connections"][0]["id"]
    result = first.post("/api/models/benchmark", params={"connection_id": connection_id}, json={"model": "qwen3:8b"})

    restarted = make_client()

    listed = restarted.get("/api/benchmarks", params={"connection_id": connection_id}).json()
    assert listed == {"benchmarks": [result.json()]}


def test_each_server_has_its_own_benchmarks(client: TestClient, ollama: respx.MockRouter) -> None:
    other = client.post("/api/connections", json={"name": "Other", "url": OTHER_URL}).json()
    ollama.get(f"{OTHER_URL}/api/ps").respond(json={"models": []})
    ollama.post(f"{OTHER_URL}/api/generate").respond(json={**GENERATED, "eval_duration": 2_000_000_000})

    client.post("/api/models/benchmark", params={"connection_id": other["id"]}, json={"model": "qwen3:8b"})

    assert client.get("/api/benchmarks").json() == {"benchmarks": []}
    on_other = client.get("/api/benchmarks", params={"connection_id": other["id"]}).json()["benchmarks"]
    assert [(b["model"], b["gen_tok_s"], b["connection_id"]) for b in on_other] == [("qwen3:8b", 32.0, other["id"])]


def test_listing_benchmarks_reads_only_the_file(client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get("/api/ps").respond(json={"models": []})
    ollama.post("/api/generate").respond(json=GENERATED)
    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})
    calls = len(ollama.calls)

    listed = client.get("/api/benchmarks")

    # A server that is off still shows what was measured on it.
    assert listed.status_code == 200
    assert [b["model"] for b in listed.json()["benchmarks"]] == ["qwen3:8b"]
    assert len(ollama.calls) == calls


def test_benchmarks_need_a_saved_server(client: TestClient) -> None:
    listed = client.get("/api/benchmarks", params={"connection_id": "missing"})
    run = client.post("/api/models/benchmark", params={"connection_id": "missing"}, json={"model": "qwen3:8b"})

    assert listed.status_code == run.status_code == 404
    assert listed.json()["code"] == run.json()["code"] == "connection_not_found"


def test_removing_a_server_removes_its_benchmarks(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    other = client.post("/api/connections", json={"name": "Other", "url": OTHER_URL}).json()
    ollama.get(f"{OTHER_URL}/api/ps").respond(json={"models": []})
    ollama.post(f"{OTHER_URL}/api/generate").respond(json=GENERATED)
    ollama.post("/api/generate").respond(json=GENERATED)
    client.post("/api/models/benchmark", json={"model": "qwen3:8b"})
    client.post("/api/models/benchmark", json={"model": "gemma3:4b"})
    kept = client.post("/api/models/benchmark", params={"connection_id": other["id"]}, json={"model": "qwen3:8b"})

    assert client.delete(f"/api/connections/{client.params['connection_id']}").status_code == 200

    assert saved(data_dir) == [kept.json()]


def test_deleting_or_saving_over_a_model_forgets_its_benchmark(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(json=GENERATED)
    ollama.delete("/api/delete").respond(json={})
    ollama.post("/api/create").respond(json={"status": "success"})
    for model in ("qwen3:8b", "gemma3:4b", "llama3:latest"):
        client.post("/api/models/benchmark", json={"model": model})

    client.request("DELETE", "/api/models", json={"model": "gemma3:4b"})
    # Saved over with other settings: the speed measured no longer applies.
    client.post("/api/models/tune", json={"model": "llama3", "name": "llama3", "parameters": {"num_ctx": 32768}})
    # A new variant leaves the model it comes from alone.
    client.post("/api/models/tune", json={"model": "qwen3:8b", "name": "qwen3:8b-32k", "parameters": {"num_ctx": 32768}})

    listed = client.get("/api/benchmarks").json()["benchmarks"]
    assert [b["model"] for b in listed] == ["qwen3:8b"]


def test_a_copy_over_a_model_forgets_its_benchmark(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(json=GENERATED)
    ollama.post("/api/copy").respond(200)
    for model in ("qwen3:8b", "gemma3:4b"):
        client.post("/api/models/benchmark", json={"model": model})

    # gemma3:4b is now qwen3:8b under another name; the copied model keeps its speed.
    client.post("/api/models/copy", json={"source": "qwen3:8b", "destination": "Gemma3:4b"})

    listed = client.get("/api/benchmarks").json()["benchmarks"]
    assert [b["model"] for b in listed] == ["qwen3:8b"]


def test_embedding_models_cannot_be_benchmarked(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(400, json={"error": '"nomic-embed-text:latest" does not support generate'})

    response = client.post("/api/models/benchmark", json={"model": "nomic-embed-text:latest"})

    assert response.status_code == 400
    assert response.json()["code"] == "benchmark_unsupported"
    assert response.json()["params"] == {"model": "nomic-embed-text:latest"}
    assert not (data_dir / "benchmarks.json").exists()


def test_a_model_that_generates_nothing_has_no_speed(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(json={**GENERATED, "eval_count": 0, "eval_duration": 0})

    response = client.post("/api/models/benchmark", json={"model": "qwen3:8b"})

    assert response.status_code == 502
    assert response.json()["code"] == "benchmark_no_tokens"
    assert client.get("/api/benchmarks").json() == {"benchmarks": []}


def test_ollama_errors_pass_through_and_nothing_is_saved(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(404, json={"error": "model 'nope' not found"})

    response = client.post("/api/models/benchmark", json={"model": "nope"})

    assert response.status_code == 404
    assert response.json() == {"detail": "model 'nope' not found"}
    assert not (data_dir / "benchmarks.json").exists()


def test_a_benchmark_that_takes_too_long_is_a_504(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").mock(side_effect=httpx.ReadTimeout("timed out"))

    response = client.post("/api/models/benchmark", json={"model": "qwen3:235b"})

    assert response.status_code == 504
    assert response.json()["code"] == "ollama_timeout"


def test_one_benchmark_at_a_time_on_each_server(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    """A second benchmark on a server that is measuring (from another tab) is refused, not run alongside."""
    generating = threading.Event()
    finish = threading.Event()

    async def slow_generate(request: httpx.Request) -> httpx.Response:
        generating.set()
        # Until the test lets it finish (or gives up, rather than hang).
        deadline = time.monotonic() + 5
        while not finish.is_set() and time.monotonic() < deadline:
            await asyncio.sleep(0.01)
        return httpx.Response(200, json=GENERATED)

    generate = ollama.post("/api/generate").mock(side_effect=slow_generate)
    other = client.post("/api/connections", json={"name": "Other", "url": OTHER_URL}).json()
    ollama.get(f"{OTHER_URL}/api/ps").respond(json={"models": []})
    ollama.post(f"{OTHER_URL}/api/generate").respond(json=GENERATED)
    server = client.get("/api/connections").json()["connections"][0]["name"]

    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(client.post, "/api/models/benchmark", json={"model": "qwen3:8b"})
        try:
            assert generating.wait(5)
            busy = client.post("/api/models/benchmark", json={"model": "gemma3:4b"})
            elsewhere = client.post(
                "/api/models/benchmark", params={"connection_id": other["id"]}, json={"model": "qwen3:8b"}
            )
        finally:
            finish.set()
        assert first.result(timeout=10).status_code == 200

    assert busy.status_code == 409
    assert busy.json() == {
        "detail": f"A benchmark is already running on {server}. Try again once it finishes.",
        "code": "benchmark_busy",
        "params": {"server": server},
    }
    # Another server isn't held up.
    assert elsewhere.status_code == 200
    assert generate.call_count == 1
    assert [b["model"] for b in client.get("/api/benchmarks").json()["benchmarks"]] == ["qwen3:8b"]

    # Once the first one is done, the server can be measured again.
    assert client.post("/api/models/benchmark", json={"model": "gemma3:4b"}).status_code == 200


def test_a_benchmark_that_fails_frees_the_server(
    client: TestClient, ollama: respx.MockRouter, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").mock(side_effect=[httpx.ReadTimeout("timed out"), httpx.Response(200, json=GENERATED)])

    assert client.post("/api/models/benchmark", json={"model": "qwen3:8b"}).status_code == 504
    assert client.post("/api/models/benchmark", json={"model": "qwen3:8b"}).status_code == 200


@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root can write anywhere")
def test_a_result_that_cannot_be_saved_is_still_shown(
    client: TestClient, ollama: respx.MockRouter, data_dir: Path, nothing_loaded: respx.Route
) -> None:
    ollama.post("/api/generate").respond(json=GENERATED)
    data_dir.chmod(0o500)
    try:
        response = client.post("/api/models/benchmark", json={"model": "qwen3:8b"})
        listed = client.get("/api/benchmarks").json()
    finally:
        data_dir.chmod(0o755)

    assert response.status_code == 200
    assert listed == {"benchmarks": [response.json()]}
    assert not (data_dir / "benchmarks.json").exists()
    assert not list(data_dir.glob(".benchmarks-*"))


def test_unusable_records_are_left_out(data_dir: Path) -> None:
    good = Benchmark(
        connection_id="c1",
        model="qwen3:8b",
        gen_tok_s=42.5,
        prompt_tok_s=None,
        load_ms=10.0,
        eval_count=64,
        total_ms=1600.0,
        measured_at="2026-12-08T10:00:00Z",
    ).model_dump()
    data_dir.mkdir(parents=True)
    (data_dir / "benchmarks.json").write_text(
        json.dumps({"benchmarks": [good, {"model": "half a record"}, "junk", {**good, "gen_tok_s": "fast"}]})
    )
    store = BenchmarkStore(data_dir / "benchmarks.json")

    store.load()

    assert [item.model_dump() for item in store.for_connection("c1")] == [good]


@pytest.mark.parametrize("content", ["{not json", '{"benchmarks": "none"}', "[]", ""])
def test_an_unreadable_file_means_no_benchmarks(data_dir: Path, content: str) -> None:
    data_dir.mkdir(parents=True)
    (data_dir / "benchmarks.json").write_text(content)
    store = BenchmarkStore(data_dir / "benchmarks.json")

    store.load()

    assert store.for_connection("c1") == []


def test_speeds_come_from_the_counts_and_durations() -> None:
    now = datetime(2026, 12, 8, 11, 30, 5, 123456, tzinfo=timezone(timedelta(hours=1)))

    result = measure(
        {"eval_count": 100, "eval_duration": 4_000_000_000, "prompt_eval_count": 1000, "prompt_eval_duration": 250_000_000,
         "load_duration": 12_345_678, "total_duration": 4_500_000_000},
        connection_id="c1",
        model="m",
        now=now,
    )

    assert (result.gen_tok_s, result.prompt_tok_s, result.load_ms, result.total_ms) == (25.0, 4000.0, 12.3, 4500.0)
    assert result.measured_at == "2026-12-08T10:30:05Z"


@pytest.mark.parametrize(
    ("name", "key"),
    [("qwen3", "qwen3:latest"), ("Qwen3:8B", "qwen3:8b"), (" hf.co/Org/Model-GGUF:Q4_K_M ", "hf.co/org/model-gguf:q4_k_m"),
     ("registry.local:5000/team/model", "registry.local:5000/team/model:latest")],
)
def test_model_names_compare_like_ollama_does(name: str, key: str) -> None:
    assert model_key(name) == key


# --- the atomic write shared with connections.json ------------------------------------------


def test_files_are_written_whole(tmp_path: Path) -> None:
    path = tmp_path / "data" / "benchmarks.json"

    write_json_atomically(path, {"benchmarks": [{"model": "qwen3:8b", "note": "ñ"}]})

    assert json.loads(path.read_text(encoding="utf-8")) == {"benchmarks": [{"model": "qwen3:8b", "note": "ñ"}]}
    assert path.stat().st_mode & 0o777 == 0o644
    assert [p.name for p in path.parent.iterdir()] == ["benchmarks.json"]


def test_files_can_be_written_for_their_owner_only(tmp_path: Path) -> None:
    path = tmp_path / "connections.json"
    path.write_text("{}")
    os.chmod(path, 0o644)

    write_json_atomically(path, {"connections": []}, mode=0o600)

    assert json.loads(path.read_text(encoding="utf-8")) == {"connections": []}
    assert path.stat().st_mode & 0o777 == 0o600


def test_a_failed_write_leaves_the_old_file_and_no_leftovers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "benchmarks.json"
    write_json_atomically(path, {"benchmarks": ["old"]})
    synced: list[int] = []
    real_fsync = os.fsync

    def fsync(fd: int) -> None:
        synced.append(fd)
        real_fsync(fd)

    def replace(*_: Any) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(storage.os, "fsync", fsync)
    monkeypatch.setattr(storage.os, "replace", replace)

    with pytest.raises(StoreError) as caught:
        write_json_atomically(path, {"benchmarks": ["new"]})

    assert caught.value.path == path
    assert caught.value.reason == "No space left on device"
    assert synced, "the temporary file is flushed to disk before it replaces the file"
    assert json.loads(path.read_text()) == {"benchmarks": ["old"]}
    assert [p.name for p in tmp_path.iterdir()] == ["benchmarks.json"]
