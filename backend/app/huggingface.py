"""Find GGUF models on Hugging Face that Ollama can pull as hf.co/{owner}/{name}:{quantization}.

Only public information is read from the Hub's API, without a token. Nothing is
sent but the search words and the name of the repository to list.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from typing import Any

import httpx

from . import __version__
from .errors import AppError
from .schemas import HuggingFaceFile, HuggingFaceFilesResponse, HuggingFaceModel, HuggingFaceSearchResponse

HF_URL = "https://huggingface.co"
HF_TIMEOUT_SECONDS = 8.0
HF_TIMEOUT = httpx.Timeout(HF_TIMEOUT_SECONDS)
HEADERS = {"Accept": "application/json", "User-Agent": f"LlamaBarn/{__version__}"}

# owner/name, as the Hub allows them.
REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}")
# model-00001-of-00003.gguf, as llama.cpp's gguf-split names the parts.
SPLIT = re.compile(r"-(\d{5})-of-(\d{5})$")
# llama.cpp's quantization types as they appear in file names, Unsloth's dynamic "UD-" ones included.
QUANT = re.compile(
    r"(?<![A-Za-z0-9])("
    r"(?:UD-)?(?:IQ[1-4]_(?:XXS|XS|NL|S|M)|Q[2-8]_K(?:_(?:XL|S|M|L))?|Q[4-8]_[01](?:_\d_\d)?"
    r"|TQ[12]_0|BF16|F16|F32|MXFP4)"
    r")(?![A-Za-z0-9])",
    re.IGNORECASE,
)
# Files that are not a model on their own: vision projectors and importance matrices.
NOT_MODELS = ("mmproj", "imatrix")


def valid_repo(repo: str) -> bool:
    return bool(REPO.fullmatch(repo)) and ".." not in repo


def detect_quant(filename: str) -> str | None:
    """The quantization in a file name ("Qwen3-8B-Q4_K_M.gguf" → "Q4_K_M"), in capitals."""
    stem = filename.rsplit("/", 1)[-1]
    if stem.lower().endswith(".gguf"):
        stem = stem[: -len(".gguf")]
    stem = SPLIT.sub("", stem)
    found = QUANT.findall(stem)
    return found[-1].upper() if found else None


async def search_models(http: httpx.AsyncClient, query: str, limit: int) -> HuggingFaceSearchResponse:
    """GGUF repositories whose name matches, most downloaded first."""
    data = await _get(
        http,
        "/api/models",
        params=[
            ("search", query),
            ("filter", "gguf"),
            ("sort", "downloads"),
            ("direction", "-1"),
            ("limit", str(limit)),
            # Without it, the Hub leaves out lastModified.
            ("expand", "downloads"),
            ("expand", "likes"),
            ("expand", "lastModified"),
        ],
    )
    if not isinstance(data, list):
        raise _bad_response()
    models: list[HuggingFaceModel] = []
    for entry in data:
        if not isinstance(entry, dict):
            continue
        repo_id = entry.get("id") or entry.get("modelId")
        if not isinstance(repo_id, str) or not valid_repo(repo_id):
            continue
        last_modified = entry.get("lastModified")
        models.append(
            HuggingFaceModel(
                repo_id=repo_id,
                downloads=_count(entry.get("downloads")),
                likes=_count(entry.get("likes")),
                last_modified=last_modified if isinstance(last_modified, str) and last_modified else None,
            )
        )
    return HuggingFaceSearchResponse(models=models)


async def list_files(http: httpx.AsyncClient, repo: str) -> HuggingFaceFilesResponse:
    """The GGUF models in a repository, one entry per quantization (its parts together), smallest first."""
    repo = repo.strip()
    if not valid_repo(repo):
        raise AppError(
            422,
            "huggingface_repo_invalid",
            "A Hugging Face repository is named owner/name, for example unsloth/Qwen3-8B-GGUF.",
            repo=repo,
        )
    data = await _get(http, f"/api/models/{repo}", params=[("blobs", "true")], repo=repo)
    if not isinstance(data, dict) or not isinstance(data.get("siblings", []), list):
        raise _bad_response()
    repo_id = data.get("id") if isinstance(data.get("id"), str) and valid_repo(data["id"]) else repo
    gated = data.get("gated")
    return HuggingFaceFilesResponse(
        repo_id=repo_id,
        gated=bool(gated) and gated != "false",
        files=gguf_files(repo_id, data.get("siblings", [])),
    )


@dataclass
class _Group:
    """One model in a repository: a single .gguf file, or the parts of a split one."""

    first: str
    first_part: int
    quant: str | None
    size: int | None
    parts: int


def gguf_files(repo_id: str, siblings: list[Any]) -> list[HuggingFaceFile]:
    groups: dict[str, _Group] = {}
    for sibling in siblings:
        if not isinstance(sibling, dict):
            continue
        path = sibling.get("rfilename")
        if not isinstance(path, str) or not path.lower().endswith(".gguf"):
            continue
        folder, _, name = path.rpartition("/")
        if any(word in name.lower() for word in NOT_MODELS):
            continue
        stem = name[: -len(".gguf")]
        split = SPLIT.search(stem)
        part = int(split.group(1)) if split else 1
        key = f"{folder}/{stem[: split.start()] if split else stem}"
        size = _size(sibling)
        group = groups.get(key)
        if group is None:
            groups[key] = _Group(first=path, first_part=part, quant=detect_quant(name), size=size, parts=1)
            continue
        group.parts += 1
        group.size = None if group.size is None or size is None else group.size + size
        if part < group.first_part:
            group.first, group.first_part = path, part

    # A quantization names a file only when no other file has it.
    quants = Counter(group.quant for group in groups.values() if group.quant)
    files = [
        HuggingFaceFile(
            filename=group.first,
            quant=group.quant,
            size=group.size,
            parts=group.parts,
            ollama_name=(
                f"hf.co/{repo_id}:{group.quant}"
                if group.quant and quants[group.quant] == 1
                else f"hf.co/{repo_id}:{group.first.rsplit('/', 1)[-1]}"
            ),
        )
        for group in groups.values()
    ]
    files.sort(key=lambda file: (file.size is None, file.size or 0, file.filename.lower()))
    return files


async def _get(http: httpx.AsyncClient, path: str, *, params: list[tuple[str, str]], repo: str | None = None) -> Any:
    try:
        response = await http.get(f"{HF_URL}{path}", params=params, headers=HEADERS, timeout=HF_TIMEOUT)
    except httpx.TimeoutException as exc:
        if isinstance(exc, httpx.ConnectTimeout):
            raise _unreachable("the connection timed out") from exc
        raise AppError(
            504,
            "huggingface_timeout",
            f"Hugging Face didn't answer within {HF_TIMEOUT_SECONDS:g} s. Try again in a moment.",
            seconds=HF_TIMEOUT_SECONDS,
        ) from exc
    except httpx.TransportError as exc:
        raise _unreachable(str(exc) or type(exc).__name__) from exc
    status = response.status_code
    if status == 429:
        raise AppError(
            429,
            "huggingface_rate_limited",
            "Hugging Face is limiting the requests from this address. Wait a few minutes and try again.",
        )
    # The Hub answers 401 for a repository that doesn't exist, as for a private one.
    if repo is not None and status in (401, 403, 404):
        raise AppError(404, "huggingface_not_found", f"There's no public model {repo} on Hugging Face.", repo=repo)
    if response.is_error:
        raise AppError(502, "huggingface_error", f"Hugging Face answered with an error (HTTP {status}).", status=status)
    try:
        return response.json()
    except ValueError as exc:
        raise _bad_response() from exc


def _unreachable(reason: str) -> AppError:
    return AppError(
        502,
        "huggingface_unreachable",
        f"Couldn't reach Hugging Face ({reason}). Check that the machine running LlamaBarn has Internet access.",
    )


def _bad_response() -> AppError:
    return AppError(502, "huggingface_bad_response", "Hugging Face sent an answer LlamaBarn doesn't understand.")


def _count(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _size(sibling: dict[str, Any]) -> int | None:
    size = sibling.get("size")
    if not isinstance(size, int) or isinstance(size, bool):
        lfs = sibling.get("lfs")
        size = lfs.get("size") if isinstance(lfs, dict) else None
    return size if isinstance(size, int) and not isinstance(size, bool) and size >= 0 else None
