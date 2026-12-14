"""Request and response models of the LlamaBarn API."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints, field_validator

from .connections import Connection, SkippedEntry, redact_url
from .ollama_client import parse_parameters, parse_time

# Model names never contain whitespace; Ollama validates the rest.
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"^\S+$")]

# expires_at further away than this means keep_alive is negative (keep forever).
FOREVER_AFTER_SECONDS = 10 * 365 * 24 * 3600

# Ollama's /api/create ignores an empty system prompt, so a variant would keep
# the one of the model it comes from. A blank one replaces it instead.
BLANK_SYSTEM = " "

# Go durations as Ollama reads keep_alive: "5m", "1h30m", "90s".
_DURATION = re.compile(r"(?:\d+(?:\.\d+)?(?:h|m|s|ms))+")
_SECONDS = re.compile(r"[+-]?\d+")


def _int(value: Any) -> int:
    try:
        return max(int(value), 0)
    except (TypeError, ValueError):
        return 0


def _str(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _details(data: dict[str, Any]) -> dict[str, Any]:
    details = data.get("details")
    return details if isinstance(details, dict) else {}


class ModelRef(BaseModel):
    model: ModelName


class StatusResponse(BaseModel):
    status: str
    model: str


class HealthResponse(BaseModel):
    status: str = Field(description="Always `ok`: LlamaBarn is up. No Ollama server is contacted")
    app_version: str
    connections: int = Field(description="How many Ollama servers are saved")
    local_ollama_url: str = Field(description="Where an Ollama on the same machine usually is")


class PublicConnection(Connection):
    """Only the storage model may contain HTTP credentials."""

    model_config = ConfigDict(from_attributes=True)

    @field_validator("url", "chat_url")
    @classmethod
    def hide_credentials(cls, value: str | None) -> str | None:
        return redact_url(value) if value else value


class ConnectionsResponse(BaseModel):
    connections: list[PublicConnection]


ErrorCode = Field(
    default=None, description="What went wrong, as a code the web UI translates; `error` says it in English"
)
ErrorParams = Field(default=None, description="The values in the sentences of `error` and `hint`")


class NodeStatus(BaseModel):
    id: str
    online: bool
    version: str | None = None
    error: str | None = Field(default=None, description="Why the server does not answer")
    hint: str | None = Field(default=None, description="What to check, when LlamaBarn has an idea")
    error_code: str | None = ErrorCode
    error_params: dict[str, Any] | None = ErrorParams


class StatusesResponse(BaseModel):
    statuses: list[NodeStatus]


class TestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(max_length=4096)
    connection_id: str | None = None


class TestResponse(BaseModel):
    ok: bool
    url: str = Field(description="The normalized URL without credentials")
    version: str | None = None
    error: str | None = None
    hint: str | None = None
    error_code: str | None = ErrorCode
    error_params: dict[str, Any] | None = ErrorParams


class WakeRequest(BaseModel):
    """Empty. Requiring a JSON body keeps other sites from sending the request."""

    model_config = ConfigDict(extra="forbid")


class WakeResponse(BaseModel):
    status: str
    mac_address: str
    broadcast: str
    port: int


class DeletedResponse(BaseModel):
    status: str
    id: str


class FieldProblem(BaseModel):
    code: str
    params: dict[str, Any] = Field(default_factory=dict)


class ImportRequest(BaseModel):
    """The content of an export file (or of connections.json). Other keys are ignored."""

    model_config = ConfigDict(extra="ignore")

    connections: list[Any] = Field(max_length=500)


class SkippedConnection(BaseModel):
    index: int = Field(description="Position of the entry in the file, from 0")
    name: str | None = Field(default=None, description="The name the entry gives, if any")
    reason: Literal["invalid", "duplicate"]
    errors: dict[str, str] = Field(default_factory=dict, description="Field by field, for people")
    error_codes: dict[str, FieldProblem] = Field(default_factory=dict, description="Field by field, for translations")

    @classmethod
    def from_entry(cls, entry: SkippedEntry) -> SkippedConnection:
        return cls(
            index=entry.index,
            name=entry.name,
            reason="duplicate" if entry.reason == "duplicate" else "invalid",
            errors={name: str(problem) for name, problem in entry.problems.items()},
            error_codes={
                name: FieldProblem(code=problem.code, params=problem.params) for name, problem in entry.problems.items()
            },
        )


class ImportResponse(BaseModel):
    imported: list[PublicConnection]
    skipped: list[SkippedConnection]
    connections: list[PublicConnection] = Field(description="Every saved server after the import")


class RunningModel(BaseModel):
    name: str
    size: int = Field(description="Total memory used by the loaded model, in bytes")
    size_vram: int = Field(description="Part of `size` held in GPU memory")
    size_ram: int = Field(description="Part of `size` held in system RAM")
    vram_percent: float
    family: str | None = None
    parameter_size: str | None = None
    quantization_level: str | None = None
    context_length: int | None = None
    expires_at: str | None = None
    expires_in: float | None = Field(
        default=None, description="Seconds until keep_alive unloads the model; negative while unloading"
    )
    keep_alive_forever: bool = False

    @classmethod
    def from_ollama(cls, data: dict[str, Any], now: datetime) -> RunningModel:
        details = _details(data)
        size = _int(data.get("size"))
        size_vram = min(_int(data.get("size_vram")), size) if size else _int(data.get("size_vram"))
        expires_at = parse_time(data.get("expires_at"))
        expires_in: float | None = None
        forever = False
        if expires_at is not None:
            delta = (expires_at - now).total_seconds()
            if delta > FOREVER_AFTER_SECONDS:
                forever = True
            else:
                expires_in = round(delta, 1)
        context_length = data.get("context_length")
        return cls(
            name=str(data.get("name") or data.get("model") or ""),
            size=size,
            size_vram=size_vram,
            size_ram=max(size - size_vram, 0),
            vram_percent=round(size_vram / size * 100, 1) if size else 0.0,
            family=_str(details.get("family")),
            parameter_size=_str(details.get("parameter_size")),
            quantization_level=_str(details.get("quantization_level")),
            context_length=context_length if isinstance(context_length, int) and context_length > 0 else None,
            expires_at=_str(data.get("expires_at")),
            expires_in=expires_in,
            keep_alive_forever=forever,
        )


class RunningModelsResponse(BaseModel):
    models: list[RunningModel]
    total_size: int
    total_vram: int


class LocalModel(BaseModel):
    name: str
    size: int
    digest: str | None = None
    modified_at: str | None = None
    family: str | None = None
    families: list[str] = Field(default_factory=list)
    parameter_size: str | None = None
    quantization_level: str | None = None
    format: str | None = None
    parent_model: str | None = None
    remote_host: str | None = Field(default=None, description="Set for cloud models that run remotely")

    @classmethod
    def from_ollama(cls, data: dict[str, Any]) -> LocalModel:
        details = _details(data)
        families = details.get("families")
        return cls(
            name=str(data.get("name") or data.get("model") or ""),
            size=_int(data.get("size")),
            digest=_str(data.get("digest")),
            modified_at=_str(data.get("modified_at")),
            family=_str(details.get("family")),
            families=[f for f in families if isinstance(f, str)] if isinstance(families, list) else [],
            parameter_size=_str(details.get("parameter_size")),
            quantization_level=_str(details.get("quantization_level")),
            format=_str(details.get("format")),
            parent_model=_str(details.get("parent_model")),
            remote_host=_str(data.get("remote_host")),
        )


class ModelsResponse(BaseModel):
    models: list[LocalModel]
    total_size: int


class ModelDetails(BaseModel):
    name: str
    parameters: dict[str, Any] = Field(description="Parameters set on the model, parsed from Ollama's text block")
    system: str | None = None
    family: str | None = None
    parameter_size: str | None = None
    quantization_level: str | None = None
    format: str | None = None
    architecture: str | None = None
    context_length: int | None = Field(default=None, description="Longest context the model was trained for")
    parameter_count: int | None = None
    # From the GGUF metadata: what the memory a context takes depends on.
    layer_count: int | None = Field(default=None, description="Repeating blocks (layers): {architecture}.block_count")
    head_count: int | None = Field(default=None, description="Attention heads per layer")
    head_count_kv: int | None = Field(
        default=None,
        description="Key/value heads per layer. The same as head_count when the model doesn't set it; "
        "null when it differs from layer to layer",
    )
    embedding_length: int | None = None
    key_length: int | None = Field(default=None, description="Size of each key head, when the model sets it")
    value_length: int | None = Field(default=None, description="Size of each value head, when the model sets it")
    capabilities: list[str] = Field(default_factory=list)
    modified_at: str | None = None
    modelfile: str | None = Field(default=None, description="The Modelfile that would recreate the model, as Ollama prints it")
    template: str | None = Field(default=None, description="The prompt template, in Go template syntax")

    @classmethod
    def from_ollama(cls, name: str, data: dict[str, Any]) -> ModelDetails:
        details = _details(data)
        info = data.get("model_info")
        info = info if isinstance(info, dict) else {}
        architecture = _str(info.get("general.architecture"))
        context_length = info.get(f"{architecture}.context_length") if architecture else None
        parameter_count = info.get("general.parameter_count")
        capabilities = data.get("capabilities")

        def metadata(key: str) -> int | None:
            return _positive_int(info.get(f"{architecture}.{key}")) if architecture else None

        head_count = metadata("attention.head_count")
        # Without the key, every head has its own keys and values (as llama.cpp reads it).
        # A list (one value per layer) has no single answer.
        kv_key = f"{architecture}.attention.head_count_kv"
        head_count_kv = metadata("attention.head_count_kv") if kv_key in info else head_count
        # A blank prompt is how a removed one is saved (see BLANK_SYSTEM).
        system = data.get("system")
        return cls(
            name=name,
            parameters=parse_parameters(data.get("parameters")),
            system=system if isinstance(system, str) and system.strip() else None,
            family=_str(details.get("family")),
            parameter_size=_str(details.get("parameter_size")),
            quantization_level=_str(details.get("quantization_level")),
            format=_str(details.get("format")),
            architecture=architecture,
            context_length=context_length if isinstance(context_length, int) else None,
            parameter_count=parameter_count if isinstance(parameter_count, int) else None,
            layer_count=metadata("block_count"),
            head_count=head_count,
            head_count_kv=head_count_kv,
            embedding_length=metadata("embedding_length"),
            key_length=metadata("attention.key_length"),
            value_length=metadata("attention.value_length"),
            capabilities=[c for c in capabilities if isinstance(c, str)] if isinstance(capabilities, list) else [],
            modified_at=_str(data.get("modified_at")),
            modelfile=_str(data.get("modelfile")),
            template=_str(data.get("template")),
        )


class TuneParameters(BaseModel):
    """The parameters LlamaBarn edits. Anything left out keeps the base model's value."""

    model_config = ConfigDict(extra="forbid")

    num_ctx: int | None = Field(default=None, ge=1, le=16_777_216)
    temperature: float | None = Field(default=None, ge=0, le=5)
    top_p: float | None = Field(default=None, ge=0, le=1)
    top_k: int | None = Field(default=None, ge=0, le=100_000)
    min_p: float | None = Field(default=None, ge=0, le=1)
    repeat_penalty: float | None = Field(default=None, ge=0, le=5)
    num_gpu: int | None = Field(default=None, ge=-1, le=10_000, description="Layers on the GPU; -1 = automatic")


class TuneRequest(BaseModel):
    model: ModelName = Field(description="Installed model to start from")
    name: ModelName = Field(description="Name of the variant to save; may equal `model` to overwrite it")
    parameters: TuneParameters = Field(default_factory=TuneParameters)
    system: str | None = Field(
        default=None,
        max_length=100_000,
        description="Left out or null: the variant keeps the model's system prompt. Empty: it has none.",
    )

    def to_create_payload(self) -> dict[str, Any]:
        """Body for Ollama's /api/create, using its JSON schema (no Modelfile)."""
        payload: dict[str, Any] = {"model": self.name, "from": self.model, "stream": False}
        parameters = self.parameters.model_dump(exclude_none=True)
        if parameters:
            payload["parameters"] = parameters
        if self.system is not None:
            payload["system"] = self.system if self.system.strip() else BLANK_SYSTEM
        return payload


class CopyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: ModelName = Field(description="Installed model to copy")
    destination: ModelName = Field(description="Name of the copy. A model that already has it is replaced")


def ollama_keep_alive(value: str | int) -> str | int:
    """keep_alive as Ollama takes it: a duration ("5m"), seconds, or -1 to stay loaded until unloaded.

    Ollama reads a string with Go's duration syntax, which needs a unit: "-1"
    has to go as the number -1. Zero would unload the model, so it is refused.
    Raises ValueError with a message for people.
    """
    if isinstance(value, bool):
        raise ValueError("keep_alive must be a duration such as \"5m\", a number of seconds, or -1.")
    if isinstance(value, int):
        seconds = value
    else:
        text = value.strip()
        if _DURATION.fullmatch(text):
            if not any(digit in text for digit in "123456789"):
                raise ValueError("keep_alive must be longer than 0. To free the memory, unload the model instead.")
            return text
        if not _SECONDS.fullmatch(text):
            raise ValueError("keep_alive must be a duration such as \"5m\" or \"1h\", a number of seconds, or -1.")
        seconds = int(text)
    if seconds == 0:
        raise ValueError("keep_alive must be longer than 0. To free the memory, unload the model instead.")
    return -1 if seconds < 0 else seconds


class LoadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: ModelName
    # Strict: JSON true or 1.5 are mistakes, not 1 second.
    keep_alive: str | StrictInt = Field(
        default="5m",
        description='How long the model stays loaded: "5m", "30m", "1h", a number of seconds, or -1 (until unloaded)',
    )

    @field_validator("keep_alive")
    @classmethod
    def _keep_alive(cls, value: str | int) -> str | int:
        ollama_keep_alive(value)
        return value


# --- benchmarks ------------------------------------------------------------------


class Benchmark(BaseModel):
    """The last speed measured for a model on a server."""

    connection_id: str
    model: str
    gen_tok_s: float = Field(description="Tokens generated per second")
    prompt_tok_s: float | None = Field(
        default=None, description="Prompt tokens read per second; null when Ollama didn't time it"
    )
    load_ms: float = Field(description="Time to load the model into memory, in ms: close to 0 if it was loaded")
    eval_count: int = Field(description="Tokens generated (at most 64)")
    total_ms: float = Field(description="The whole request, loading included, in ms")
    measured_at: str = Field(description="When it ran: ISO 8601, UTC")


class BenchmarksResponse(BaseModel):
    benchmarks: list[Benchmark]


# --- Hugging Face ----------------------------------------------------------------


class HuggingFaceModel(BaseModel):
    repo_id: str = Field(description="owner/name on Hugging Face")
    downloads: int = Field(description="Downloads in the last 30 days")
    likes: int
    last_modified: str | None = None


class HuggingFaceSearchResponse(BaseModel):
    models: list[HuggingFaceModel]


class HuggingFaceFile(BaseModel):
    filename: str = Field(description="Path in the repository; for a model split into parts, the first part")
    quant: str | None = Field(description="Quantization read from the file name, such as Q4_K_M")
    size: int | None = Field(description="In bytes, every part included")
    parts: int = Field(default=1, description="How many files the model is split into")
    ollama_name: str = Field(
        description="The name to pull: hf.co/{repo}:{quant}, or hf.co/{repo}:{file} when the quantization "
        "isn't enough to tell the files apart"
    )


class HuggingFaceFilesResponse(BaseModel):
    repo_id: str
    gated: bool = Field(default=False, description="Hugging Face asks people to accept conditions before downloading")
    files: list[HuggingFaceFile]
