"""LlamaBarn API: a thin proxy in front of one Ollama server, plus the web UI."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Annotated, Any

import anyio
import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__
from .config import Settings
from .ollama_client import OllamaClient, OllamaError, OllamaUnavailable, parse_time
from .schemas import (
    HealthResponse,
    LocalModel,
    ModelDetails,
    ModelRef,
    ModelsResponse,
    RunningModel,
    RunningModelsResponse,
    StatusResponse,
    TuneRequest,
)

logger = logging.getLogger("llamabarn")

# While a pull is silent (Ollama hashing a large blob, for instance), send an SSE
# comment this often so that reverse proxies do not drop the connection.
PULL_HEARTBEAT_SECONDS = 15.0


def get_ollama(request: Request) -> OllamaClient:
    return request.app.state.ollama


Ollama = Annotated[OllamaClient, Depends(get_ollama)]


def _sse(data: dict[str, Any]) -> str:
    return f"data: {json.dumps(data, separators=(',', ':'))}\n\n"


async def pull_events(upstream: httpx.Response, model: str) -> AsyncIterator[str]:
    """Relay Ollama's NDJSON pull progress as Server-Sent Events.

    A separate task reads from Ollama so that heartbeats can be sent while it is
    quiet. However the stream ends (success, error, or the browser going away),
    the connection to Ollama is closed, which makes Ollama stop the download.
    """
    queue: asyncio.Queue[object] = asyncio.Queue()
    end = object()

    async def read_upstream() -> None:
        try:
            async for line in upstream.aiter_lines():
                queue.put_nowait(line)
        except Exception as exc:  # noqa: BLE001 - reported to the browser below
            queue.put_nowait(exc)
        finally:
            queue.put_nowait(end)

    reader = asyncio.create_task(read_upstream())
    succeeded = False
    try:
        while True:
            try:
                item = await asyncio.wait_for(queue.get(), timeout=PULL_HEARTBEAT_SECONDS)
            except TimeoutError:
                yield ": keep-alive\n\n"
                continue
            if item is end:
                break
            if isinstance(item, Exception):
                yield _sse({"error": f"Lost the connection to Ollama during the download ({item or type(item).__name__})"})
                return
            try:
                event = json.loads(str(item))
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            if event.get("error"):
                yield _sse({"error": str(event["error"])})
                return
            if event.get("status") == "success":
                succeeded = True
            yield _sse(event)
        if not succeeded:
            yield _sse({"error": "Ollama closed the download before it finished"})
    finally:
        reader.cancel()
        with anyio.CancelScope(shield=True):
            with contextlib.suppress(asyncio.CancelledError):
                await reader
            await upstream.aclose()
        logger.info("Pull of %s %s", model, "finished" if succeeded else "stopped")


def create_app(settings: Settings | None = None, *, transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    _configure_logging()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.ollama = OllamaClient(
            settings.ollama_url, display_url=settings.public_ollama_url, transport=transport
        )
        logger.info("LlamaBarn %s managing Ollama at %s", __version__, settings.public_ollama_url)
        try:
            yield
        finally:
            await app.state.ollama.aclose()

    app = FastAPI(
        title="LlamaBarn",
        version=__version__,
        summary="Pull, tune and manage the models of a local Ollama server.",
        lifespan=lifespan,
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )

    @app.exception_handler(OllamaUnavailable)
    async def ollama_unavailable(_: Request, exc: OllamaUnavailable) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=504 if exc.timed_out else 502)

    @app.exception_handler(OllamaError)
    async def ollama_error(_: Request, exc: OllamaError) -> JSONResponse:
        # Ollama's 4xx answers (unknown model, invalid name...) are meaningful to
        # the user; a 5xx is an upstream failure.
        status = exc.status_code if 400 <= exc.status_code < 500 else 502
        return JSONResponse({"detail": exc.message}, status_code=status)

    @app.get("/api/health", response_model=HealthResponse, tags=["status"])
    async def health(ollama: Ollama) -> HealthResponse:
        """Whether Ollama answers. Always 200, so the UI can show the state."""
        try:
            version = await ollama.version()
        except (OllamaUnavailable, OllamaError) as exc:
            return HealthResponse(
                connected=False, ollama_url=settings.public_ollama_url, error=str(exc), app_version=__version__
            )
        return HealthResponse(
            connected=True, ollama_url=settings.public_ollama_url, version=version, app_version=__version__
        )

    @app.get("/api/ps", response_model=RunningModelsResponse, tags=["memory"])
    async def running_models(ollama: Ollama) -> RunningModelsResponse:
        """Models loaded in memory, with their GPU / RAM split."""
        now = datetime.now(timezone.utc)
        models = sorted((RunningModel.from_ollama(m, now) for m in await ollama.running()), key=lambda m: m.name)
        return RunningModelsResponse(
            models=models,
            total_size=sum(m.size for m in models),
            total_vram=sum(m.size_vram for m in models),
        )

    @app.post("/api/unload", response_model=StatusResponse, tags=["memory"])
    async def unload_model(body: ModelRef, ollama: Ollama) -> StatusResponse:
        """Evict a model from memory now, whatever its keep_alive."""
        await ollama.unload(body.model)
        return StatusResponse(status="unloaded", model=body.model)

    @app.get("/api/models", response_model=ModelsResponse, tags=["models"])
    async def list_models(ollama: Ollama) -> ModelsResponse:
        """Installed models, most recently modified first."""
        oldest = datetime.min.replace(tzinfo=timezone.utc)
        models = [LocalModel.from_ollama(m) for m in await ollama.tags()]
        models.sort(key=lambda m: parse_time(m.modified_at) or oldest, reverse=True)
        return ModelsResponse(models=models, total_size=sum(m.size for m in models))

    @app.post("/api/models/show", response_model=ModelDetails, tags=["models"])
    async def show_model(body: ModelRef, ollama: Ollama) -> ModelDetails:
        """Details of one model, with its parameters as a dictionary."""
        return ModelDetails.from_ollama(body.model, await ollama.show(body.model))

    @app.post("/api/models/tune", response_model=StatusResponse, tags=["models"])
    async def tune_model(body: TuneRequest, ollama: Ollama) -> StatusResponse:
        """Save a variant of a model with new parameters (no Modelfile involved)."""
        await ollama.create(body.to_create_payload())
        logger.info("Saved %s from %s", body.name, body.model)
        return StatusResponse(status="created", model=body.name)

    @app.delete("/api/models", response_model=StatusResponse, tags=["models"])
    async def delete_model(body: ModelRef, ollama: Ollama) -> StatusResponse:
        """Delete a model and free its disk space."""
        await ollama.delete(body.model)
        logger.info("Deleted %s", body.model)
        return StatusResponse(status="deleted", model=body.model)

    @app.post(
        "/api/models/pull",
        tags=["models"],
        response_class=StreamingResponse,
        responses={200: {"content": {"text/event-stream": {}}, "description": "Progress events"}},
    )
    async def pull_model(body: ModelRef, ollama: Ollama) -> StreamingResponse:
        """Download a model (library name or hf.co/...), streaming progress as SSE.

        Closing the request cancels the download in Ollama.
        """
        upstream = await ollama.open_pull(body.model)
        logger.info("Pulling %s", body.model)
        return StreamingResponse(
            pull_events(upstream, body.model),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            background=BackgroundTask(upstream.aclose),
        )

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    async def unknown_api_route(path: str) -> None:
        raise HTTPException(status_code=404, detail=f"Unknown API endpoint: /api/{path}")

    if (settings.static_dir / "index.html").is_file():
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="ui")
    else:
        logger.warning("No built UI in %s: only the API is served", settings.static_dir)

        @app.get("/", include_in_schema=False)
        async def ui_not_built() -> JSONResponse:
            return JSONResponse(
                {"detail": "The web UI is not built. Run `npm run build` in frontend/ or use `npm run dev`."},
                status_code=404,
            )

    return app


def _configure_logging() -> None:
    if logger.handlers or logging.getLogger().handlers:
        return
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(levelname)s:     %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)


app = create_app()
