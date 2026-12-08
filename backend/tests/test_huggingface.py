"""Searching Hugging Face for GGUF models, against a fake Hub API."""

from __future__ import annotations

from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.huggingface import detect_quant

HF = "https://huggingface.co"


def blob(name: str, size: int | None = None, *, lfs: bool = True) -> dict[str, Any]:
    entry: dict[str, Any] = {"rfilename": name, "blobId": "0" * 40}
    if size is not None:
        entry["size"] = size
        if lfs:
            entry["lfs"] = {"size": size, "sha256": "f" * 64, "pointerSize": 135}
    return entry


# --- search ----------------------------------------------------------------------------------


def test_search_lists_gguf_repositories_most_downloaded_first(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.get(f"{HF}/api/models").respond(
        json=[
            {"_id": "1", "id": "Qwen/Qwen3-8B-GGUF", "downloads": 883249, "likes": 426, "lastModified": "2025-05-21T06:31:50.000Z"},
            {"_id": "2", "id": "unsloth/Qwen3-8B-GGUF", "downloads": 225320, "likes": 165},
            {"_id": "3", "id": "not a repo"},
            "junk",
        ]
    )

    # No Ollama server is needed to search.
    response = empty_client.get("/api/huggingface/search", params={"q": "  qwen3 8b ", "limit": 5})

    assert response.status_code == 200
    assert response.json() == {
        "models": [
            {"repo_id": "Qwen/Qwen3-8B-GGUF", "downloads": 883249, "likes": 426, "last_modified": "2025-05-21T06:31:50.000Z"},
            {"repo_id": "unsloth/Qwen3-8B-GGUF", "downloads": 225320, "likes": 165, "last_modified": None},
        ]
    }
    request = route.calls.last.request
    assert request.url.params.multi_items() == [
        ("search", "qwen3 8b"),
        ("filter", "gguf"),
        ("sort", "downloads"),
        ("direction", "-1"),
        ("limit", "5"),
        ("expand", "downloads"),
        ("expand", "likes"),
        ("expand", "lastModified"),
    ]
    assert request.extensions["timeout"]["read"] == 8
    assert request.headers["user-agent"].startswith("LlamaBarn/")


def test_ten_results_unless_told_otherwise(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.get(f"{HF}/api/models").respond(json=[])

    assert empty_client.get("/api/huggingface/search", params={"q": "gemma"}).json() == {"models": []}
    assert route.calls.last.request.url.params["limit"] == "10"


def test_blank_searches_ask_nothing(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.get(f"{HF}/api/models").respond(json=[])

    response = empty_client.get("/api/huggingface/search", params={"q": "   "})

    assert response.json() == {"models": []}
    assert not route.called


@pytest.mark.parametrize("params", [{}, {"q": "qwen", "limit": 0}, {"q": "qwen", "limit": 51}, {"q": "x" * 201}])
def test_search_parameters_are_checked(empty_client: TestClient, ollama: respx.MockRouter, params: dict[str, Any]) -> None:
    route = ollama.get(f"{HF}/api/models").respond(json=[])

    assert empty_client.get("/api/huggingface/search", params=params).status_code == 422
    assert not route.called


# --- files of a repository ---------------------------------------------------------------------


def test_files_are_the_gguf_quantizations_smallest_first(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    route = ollama.get(f"{HF}/api/models/unsloth/Qwen3-8B-GGUF").respond(
        json={
            "id": "unsloth/Qwen3-8B-GGUF",
            "gated": False,
            "siblings": [
                blob(".gitattributes", 3083, lfs=False),
                blob("README.md", 20119, lfs=False),
                blob("Qwen3-8B-Q8_0.gguf", 8_709_519_168),
                blob("Qwen3-8B-Q4_K_M.gguf", 4_027_784_512),
                blob("Qwen3-8B-UD-Q4_K_XL.gguf", 5_135_722_304),
                blob("Qwen3-8B-BF16.gguf", 16_388_044_384),
                # The parts of a split model, in any order, count as one.
                blob("Q6_K/Qwen3-8B-Q6_K-00002-of-00002.gguf", 3_000_000_000),
                blob("Q6_K/Qwen3-8B-Q6_K-00001-of-00002.gguf", 3_725_900_096),
                # Not models on their own.
                blob("mmproj-Qwen3-8B-F16.gguf", 1_000_000),
                blob("Qwen3-8B.imatrix.gguf", 5_000_000),
                blob("imatrix_unsloth.dat", 5_316_778),
                # The size only in the LFS pointer.
                {"rfilename": "Qwen3-8B-Q2_K.gguf", "lfs": {"size": 3_281_733_440}},
                # No quantization in the name.
                blob("qwen3-8b-custom.gguf", 4_500_000_000),
                {"rfilename": "Qwen3-8B-IQ4_XS.gguf"},
            ],
        }
    )

    response = empty_client.get("/api/huggingface/files", params={"repo": "unsloth/Qwen3-8B-GGUF"})

    assert response.status_code == 200
    assert route.calls.last.request.url.params["blobs"] == "true"
    assert route.calls.last.request.extensions["timeout"]["read"] == 8
    body = response.json()
    assert body["repo_id"] == "unsloth/Qwen3-8B-GGUF"
    assert body["gated"] is False
    repo = "hf.co/unsloth/Qwen3-8B-GGUF"
    assert body["files"] == [
        {"filename": "Qwen3-8B-Q2_K.gguf", "quant": "Q2_K", "size": 3_281_733_440, "parts": 1, "ollama_name": f"{repo}:Q2_K"},
        {"filename": "Qwen3-8B-Q4_K_M.gguf", "quant": "Q4_K_M", "size": 4_027_784_512, "parts": 1, "ollama_name": f"{repo}:Q4_K_M"},
        {"filename": "qwen3-8b-custom.gguf", "quant": None, "size": 4_500_000_000, "parts": 1, "ollama_name": f"{repo}:qwen3-8b-custom.gguf"},
        {"filename": "Qwen3-8B-UD-Q4_K_XL.gguf", "quant": "UD-Q4_K_XL", "size": 5_135_722_304, "parts": 1, "ollama_name": f"{repo}:UD-Q4_K_XL"},
        {"filename": "Q6_K/Qwen3-8B-Q6_K-00001-of-00002.gguf", "quant": "Q6_K", "size": 6_725_900_096, "parts": 2, "ollama_name": f"{repo}:Q6_K"},
        {"filename": "Qwen3-8B-Q8_0.gguf", "quant": "Q8_0", "size": 8_709_519_168, "parts": 1, "ollama_name": f"{repo}:Q8_0"},
        {"filename": "Qwen3-8B-BF16.gguf", "quant": "BF16", "size": 16_388_044_384, "parts": 1, "ollama_name": f"{repo}:BF16"},
        {"filename": "Qwen3-8B-IQ4_XS.gguf", "quant": "IQ4_XS", "size": None, "parts": 1, "ollama_name": f"{repo}:IQ4_XS"},
    ]


def test_a_quantization_shared_by_two_files_names_each_file(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get(f"{HF}/api/models/someone/Mixed-GGUF").respond(
        json={
            "id": "someone/Mixed-GGUF",
            "siblings": [blob("Mixed-Base-Q5_K_M.gguf", 2), blob("Mixed-Instruct-Q5_K_M.gguf", 1), blob("Mixed-Q8_0.gguf", 3)],
        }
    )

    files = empty_client.get("/api/huggingface/files", params={"repo": "someone/Mixed-GGUF"}).json()["files"]

    assert [file["ollama_name"] for file in files] == [
        "hf.co/someone/Mixed-GGUF:Mixed-Instruct-Q5_K_M.gguf",
        "hf.co/someone/Mixed-GGUF:Mixed-Base-Q5_K_M.gguf",
        "hf.co/someone/Mixed-GGUF:Q8_0",
    ]


def test_the_name_hugging_face_gives_is_used(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get(f"{HF}/api/models/UNSLOTH/qwen3-8b-gguf").respond(
        json={"id": "unsloth/Qwen3-8B-GGUF", "gated": "auto", "siblings": [blob("Qwen3-8B-Q4_K_M.gguf", 1)]}
    )

    body = empty_client.get("/api/huggingface/files", params={"repo": "UNSLOTH/qwen3-8b-gguf"}).json()

    assert body["repo_id"] == "unsloth/Qwen3-8B-GGUF"
    assert body["gated"] is True
    assert body["files"][0]["ollama_name"] == "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"


def test_a_repository_without_gguf_files(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    ollama.get(f"{HF}/api/models/Qwen/Qwen3-8B").respond(
        json={"id": "Qwen/Qwen3-8B", "siblings": [blob("model-00001-of-00005.safetensors", 4), blob("config.json", 1, lfs=False)]}
    )

    body = empty_client.get("/api/huggingface/files", params={"repo": "Qwen/Qwen3-8B"}).json()

    assert body == {"repo_id": "Qwen/Qwen3-8B", "gated": False, "files": []}


@pytest.mark.parametrize("repo", ["", "qwen3", "a/b/c", "../etc/passwd", "owner/..", "owner/na me", "-owner/name", "owner/name?x=1"])
def test_the_repository_name_is_checked(empty_client: TestClient, ollama: respx.MockRouter, repo: str) -> None:
    response = empty_client.get("/api/huggingface/files", params={"repo": repo})

    assert response.status_code == 422
    assert response.json()["code"] == "huggingface_repo_invalid"
    assert not ollama.calls


def test_a_repository_that_does_not_exist(empty_client: TestClient, ollama: respx.MockRouter) -> None:
    # The Hub answers 401, not 404, for a repository it doesn't have (or a private one).
    ollama.get(f"{HF}/api/models/nobody/nothing").respond(401, json={"error": "Invalid username or password."})

    response = empty_client.get("/api/huggingface/files", params={"repo": "nobody/nothing"})

    assert response.status_code == 404
    assert response.json() == {
        "detail": "There's no public model nobody/nothing on Hugging Face.",
        "code": "huggingface_not_found",
        "params": {"repo": "nobody/nothing"},
    }


def refused(request: httpx.Request) -> None:
    raise httpx.ConnectError("[Errno -3] Temporary failure in name resolution", request=request)


@pytest.mark.parametrize(
    ("upstream", "status", "code", "params"),
    [
        (httpx.Response(429, json={"error": "rate limited"}), 429, "huggingface_rate_limited", {}),
        (httpx.Response(503, text="<html>down</html>"), 502, "huggingface_error", {"status": 503}),
        (httpx.Response(200, text="<html>not json</html>"), 502, "huggingface_bad_response", {}),
        (httpx.Response(200, json={"error": "a dict where a list should be"}), 502, "huggingface_bad_response", {}),
        (refused, 502, "huggingface_unreachable", {}),
        (httpx.ConnectTimeout("connect timed out"), 502, "huggingface_unreachable", {}),
        (httpx.ReadTimeout("read timed out"), 504, "huggingface_timeout", {"seconds": 8.0}),
    ],
)
def test_search_failures_are_explained(
    empty_client: TestClient, ollama: respx.MockRouter, upstream: Any, status: int, code: str, params: dict[str, Any]
) -> None:
    route = ollama.get(f"{HF}/api/models")
    if isinstance(upstream, httpx.Response):
        route.mock(return_value=upstream)
    else:
        route.mock(side_effect=upstream)

    response = empty_client.get("/api/huggingface/search", params={"q": "qwen3"})

    assert response.status_code == status
    assert response.json()["code"] == code
    assert response.json()["params"] == params


@pytest.mark.parametrize(
    ("upstream", "status", "code"),
    [
        (httpx.Response(429), 429, "huggingface_rate_limited"),
        (httpx.Response(500), 502, "huggingface_error"),
        (httpx.Response(200, json=["not", "a", "repository"]), 502, "huggingface_bad_response"),
        (httpx.Response(200, json={"id": "a/b", "siblings": "none"}), 502, "huggingface_bad_response"),
        (httpx.ReadTimeout("read timed out"), 504, "huggingface_timeout"),
    ],
)
def test_file_listing_failures_are_explained(
    empty_client: TestClient, ollama: respx.MockRouter, upstream: Any, status: int, code: str
) -> None:
    route = ollama.get(f"{HF}/api/models/a/b")
    if isinstance(upstream, httpx.Response):
        route.mock(return_value=upstream)
    else:
        route.mock(side_effect=upstream)

    response = empty_client.get("/api/huggingface/files", params={"repo": "a/b"})

    assert response.status_code == status
    assert response.json()["code"] == code


@pytest.mark.parametrize(
    ("filename", "quant"),
    [
        ("Qwen3-8B-Q4_K_M.gguf", "Q4_K_M"),
        ("qwen3-8b-q4_k_m.gguf", "Q4_K_M"),
        ("Llama-3.2-3B-Instruct.Q5_K_S.gguf", "Q5_K_S"),
        ("model_q8_0.gguf", "Q8_0"),
        ("Qwen3-8B-UD-Q4_K_XL.gguf", "UD-Q4_K_XL"),
        ("Qwen3-8B-UD-IQ1_S.gguf", "UD-IQ1_S"),
        ("Llama-3.2-3B-Instruct-IQ3_M.gguf", "IQ3_M"),
        ("Qwen3-8B-IQ2_XXS.gguf", "IQ2_XXS"),
        ("Qwen3-8B-IQ4_NL.gguf", "IQ4_NL"),
        ("Qwen3-8B-Q2_K_L.gguf", "Q2_K_L"),
        ("Qwen3-8B-Q6_K.gguf", "Q6_K"),
        ("phi-4-Q4_0_4_4.gguf", "Q4_0_4_4"),
        ("Qwen3-8B-BF16.gguf", "BF16"),
        ("Qwen3-8B-F16.gguf", "F16"),
        ("tiny-f32.gguf", "F32"),
        ("gpt-oss-20b-MXFP4.gguf", "MXFP4"),
        ("BitNet-TQ1_0.gguf", "TQ1_0"),
        ("Q4_K_M/Qwen3-235B-A22B-Q4_K_M-00001-of-00003.gguf", "Q4_K_M"),
        ("Qwen3-8B.gguf", None),
        ("Q4-is-not-a-quant.gguf", None),
        ("QwQ-32B.gguf", None),
    ],
)
def test_quantizations_are_read_from_file_names(filename: str, quant: str | None) -> None:
    assert detect_quant(filename) == quant
