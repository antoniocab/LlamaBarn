"""Request and response models of the LlamaBarn API."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .connections import Connection
from .ollama_client import parse_parameters, parse_time

# Model names never contain whitespace; Ollama validates the rest.
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"^\S+$")]

# expires_at further away than this means keep_alive is negative (keep forever).
FOREVER_AFTER_SECONDS = 10 * 365 * 24 * 3600


def _int(value: Any) -> int:
    try:
        return max(int(value), 0)
    except (TypeError, ValueError):
        return 0


def _str(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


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


class ConnectionsResponse(BaseModel):
    connections: list[Connection]


class NodeStatus(BaseModel):
    id: str
    online: bool
    version: str | None = None
    error: str | None = Field(default=None, description="Why the server does not answer")
    hint: str | None = Field(default=None, description="What to check, when LlamaBarn has an idea")


class StatusesResponse(BaseModel):
    statuses: list[NodeStatus]


class TestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(max_length=4096)


class TestResponse(BaseModel):
    ok: bool
    url: str = Field(description="The URL as LlamaBarn would save it")
    version: str | None = None
    error: str | None = None
    hint: str | None = None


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
    capabilities: list[str] = Field(default_factory=list)
    modified_at: str | None = None

    @classmethod
    def from_ollama(cls, name: str, data: dict[str, Any]) -> ModelDetails:
        details = _details(data)
        info = data.get("model_info")
        info = info if isinstance(info, dict) else {}
        architecture = _str(info.get("general.architecture"))
        context_length = info.get(f"{architecture}.context_length") if architecture else None
        parameter_count = info.get("general.parameter_count")
        capabilities = data.get("capabilities")
        return cls(
            name=name,
            parameters=parse_parameters(data.get("parameters")),
            system=_str(data.get("system")),
            family=_str(details.get("family")),
            parameter_size=_str(details.get("parameter_size")),
            quantization_level=_str(details.get("quantization_level")),
            format=_str(details.get("format")),
            architecture=architecture,
            context_length=context_length if isinstance(context_length, int) else None,
            parameter_count=parameter_count if isinstance(parameter_count, int) else None,
            capabilities=[c for c in capabilities if isinstance(c, str)] if isinstance(capabilities, list) else [],
            modified_at=_str(data.get("modified_at")),
        )


class TuneParameters(BaseModel):
    """The parameters LlamaBarn edits. Anything left out keeps the base model's value."""

    model_config = ConfigDict(extra="forbid")

    num_ctx: int | None = Field(default=None, ge=1, le=16_777_216)
    temperature: float | None = Field(default=None, ge=0, le=5)
    top_p: float | None = Field(default=None, ge=0, le=1)
    top_k: int | None = Field(default=None, ge=0, le=100_000)
    repeat_penalty: float | None = Field(default=None, ge=0, le=5)
    num_gpu: int | None = Field(default=None, ge=-1, le=10_000, description="Layers on the GPU; -1 = automatic")


class TuneRequest(BaseModel):
    model: ModelName = Field(description="Installed model to start from")
    name: ModelName = Field(description="Name of the variant to save; may equal `model` to overwrite it")
    parameters: TuneParameters = Field(default_factory=TuneParameters)
    system: str | None = Field(default=None, max_length=100_000)

    def to_create_payload(self) -> dict[str, Any]:
        """Body for Ollama's /api/create, using its JSON schema (no Modelfile)."""
        payload: dict[str, Any] = {"model": self.name, "from": self.model, "stream": False}
        parameters = self.parameters.model_dump(exclude_none=True)
        if parameters:
            payload["parameters"] = parameters
        if self.system and self.system.strip():
            payload["system"] = self.system
        return payload
