"""LlamaBarn API: a thin proxy in front of the saved Ollama servers, plus the web UI."""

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
from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__, huggingface, wol
from .benchmarks import BenchmarkStore, model_key, run_benchmark
from .browser import BrowserProtection
from .config import LOCALHOST_OLLAMA_URL, Settings, detect_local_ollama_url
from .connections import (
    Connection,
    ConnectionInput,
    ConnectionNotFound,
    ConnectionStore,
    DuplicateConnection,
    FieldError,
    InvalidConnection,
    normalize_url,
    redact_url,
)
from .errors import AppError, error_body
from .ollama_client import DEFAULT_TIMEOUT, OllamaClient, OllamaError, OllamaUnavailable, parse_time
from .presets import DuplicatePreset, InvalidPreset, Preset, PresetInput, PresetNotFound, PresetsResponse, PresetStore
from .probe import ProbeResult, probe
from .schemas import (
    Benchmark,
    BenchmarksResponse,
    ConnectionsResponse,
    CopyRequest,
    DeletedResponse,
    HealthResponse,
    HuggingFaceFilesResponse,
    HuggingFaceSearchResponse,
    ImportRequest,
    ImportResponse,
    LoadRequest,
    LocalModel,
    ModelDetails,
    ModelRef,
    ModelsResponse,
    NodeStatus,
    PublicConnection,
    RunningModel,
    RunningModelsResponse,
    SkippedConnection,
    StatusesResponse,
    StatusResponse,
    TestRequest,
    TestResponse,
    TuneRequest,
    WakeRequest,
    WakeResponse,
    ollama_keep_alive,
)
from .storage import StoreError

logger = logging.getLogger("llamabarn")

# While a pull is silent (Ollama hashing a large blob, for instance), send an SSE
# comment this often so that reverse proxies do not drop the connection.
PULL_HEARTBEAT_SECONDS = 15.0

NO_CONNECTIONS = "No Ollama server is set up yet. Add a connection first."
# Finding out where a local Ollama is may need a name lookup: never hold up the start for long.
DETECT_TIMEOUT_SECONDS = 3.0


# The API reference is Swagger UI with a way back to the dashboard at the end.
BACK_TO_APP = """
<nav class="llamabarn-back" aria-label="LlamaBarn">
  <a href="/"><span aria-hidden="true">&larr;</span> Back to LlamaBarn</a>
</nav>
<style>
  .llamabarn-back { display: flex; justify-content: center; padding: 2.5rem 1rem 3.5rem; }
  .llamabarn-back a {
    display: inline-flex; gap: 0.5rem; align-items: center; padding: 0.75rem 1.25rem;
    border-radius: 0.5rem; background: #f97316; color: #0b0f19; text-decoration: none;
    font: 600 15px/1.2 system-ui, sans-serif;
  }
  .llamabarn-back a:hover { background: #ff8a3d; }
  .llamabarn-back a:focus-visible { outline: 2px solid #0b0f19; outline-offset: 3px; }
</style>
"""


def get_store(request: Request) -> ConnectionStore:
    return request.app.state.store


async def strip_request_credentials(request: httpx.Request) -> None:
    # HTTPX has already built the Authorization header. Keep credentials out of its URL logs.
    if request.url.userinfo:
        request.url = request.url.copy_with(userinfo=b"")


def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


def get_benchmarks(request: Request) -> BenchmarkStore:
    return request.app.state.benchmarks


def get_presets(request: Request) -> PresetStore:
    return request.app.state.presets


def get_measuring(request: Request) -> set[str]:
    """The ids of the servers with a benchmark under way."""
    return request.app.state.measuring


Store = Annotated[ConnectionStore, Depends(get_store)]
Http = Annotated[httpx.AsyncClient, Depends(get_http)]
Benchmarks = Annotated[BenchmarkStore, Depends(get_benchmarks)]
Presets = Annotated[PresetStore, Depends(get_presets)]
Measuring = Annotated[set[str], Depends(get_measuring)]


def selected_connection(
    store: Store,
    connection_id: Annotated[
        str | None, Query(description="The saved Ollama server to work on (an id from /api/connections)")
    ] = None,
) -> Connection:
    """The server a model operation is for, named by the `connection_id` query parameter."""
    if store.is_empty:
        raise AppError(400, "no_connections", NO_CONNECTIONS)
    if not connection_id:
        raise AppError(400, "connection_required", "Choose an Ollama server: add ?connection_id=… to the request.")
    connection = store.get(connection_id)
    if connection is None:
        raise ConnectionNotFound(connection_id)
    return connection


def saved_connection(connection_id: str, store: Store) -> Connection:
    """The connection named in the path."""
    connection = store.get(connection_id)
    if connection is None:
        raise ConnectionNotFound(connection_id)
    return connection


def get_ollama(connection: Annotated[Connection, Depends(selected_connection)], http: Http) -> OllamaClient:
    return OllamaClient(http, connection.url, name=connection.name)


Ollama = Annotated[OllamaClient, Depends(get_ollama)]
Selected = Annotated[Connection, Depends(selected_connection)]
Saved = Annotated[Connection, Depends(saved_connection)]


def node_status(connection: Connection, result: ProbeResult) -> NodeStatus:
    return NodeStatus(
        id=connection.id,
        online=result.online,
        version=result.version,
        error=result.error,
        hint=result.hint,
        error_code=result.error_code,
        error_params=result.error_params,
    )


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
                reason = str(item) or type(item).__name__
                yield _sse(
                    {
                        "error": f"Lost the connection to Ollama during the download ({reason})",
                        "code": "pull_connection_lost",
                        "params": {"detail": reason},
                    }
                )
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
            yield _sse({"error": "Ollama closed the download before it finished", "code": "pull_incomplete", "params": {}})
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
        store = ConnectionStore(settings.connections_file)
        store.load()
        store.seed(settings.ollama_url, settings.chat_url)
        app.state.store = store
        benchmarks = BenchmarkStore(settings.benchmarks_file)
        benchmarks.load()
        app.state.benchmarks = benchmarks
        presets = PresetStore(settings.presets_file)
        presets.load()
        app.state.presets = presets
        # One benchmark at a time on each server (two browser tabs could start two).
        app.state.measuring = set()
        try:
            app.state.local_ollama_url = await asyncio.wait_for(
                asyncio.to_thread(detect_local_ollama_url), DETECT_TIMEOUT_SECONDS
            )
        except TimeoutError:
            app.state.local_ollama_url = LOCALHOST_OLLAMA_URL
        app.state.http = httpx.AsyncClient(
            timeout=DEFAULT_TIMEOUT, transport=transport, event_hooks={"request": [strip_request_credentials]}
        )
        count = len(store.list())
        logger.info(
            "LlamaBarn %s: %s in %s",
            __version__,
            f"{count} Ollama server{'' if count == 1 else 's'}" if count else "no Ollama server yet",
            store.path,
        )
        try:
            yield
        finally:
            await app.state.http.aclose()

    app = FastAPI(
        title="LlamaBarn",
        version=__version__,
        summary="Pull, tune and manage the models of the Ollama servers on your network.",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )

    app.add_middleware(BrowserProtection, password=settings.password)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        # FastAPI's default response includes the rejected input, sometimes the entire body.
        details = [{key: error[key] for key in ("loc", "msg", "type")} for error in exc.errors()]
        return JSONResponse({"detail": details}, status_code=422)

    @app.exception_handler(AppError)
    async def app_error(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(error_body(str(exc), exc.code, exc.params), status_code=exc.status_code)

    @app.exception_handler(OllamaUnavailable)
    async def ollama_unavailable(_: Request, exc: OllamaUnavailable) -> JSONResponse:
        return JSONResponse(error_body(str(exc), exc.code, exc.params), status_code=504 if exc.timed_out else 502)

    @app.exception_handler(OllamaError)
    async def ollama_error(_: Request, exc: OllamaError) -> JSONResponse:
        # Ollama's 4xx answers (unknown model, invalid name...) are meaningful to
        # the user; a 5xx is an upstream failure.
        status = exc.status_code if 400 <= exc.status_code < 500 else 502
        return JSONResponse(error_body(exc.message, exc.code, exc.params), status_code=status)

    @app.exception_handler(InvalidConnection)
    async def invalid_connection(_: Request, exc: InvalidConnection) -> JSONResponse:
        # Field by field, so the form can show each message next to its field.
        duplicate = isinstance(exc, DuplicateConnection)
        detail = str(exc) if duplicate else "Check the highlighted fields."
        body = error_body(detail, "duplicate_connection" if duplicate else "invalid_connection")
        return JSONResponse(
            {**body, "errors": exc.errors, "error_codes": exc.codes}, status_code=409 if duplicate else 422
        )

    @app.exception_handler(InvalidPreset)
    async def invalid_preset(_: Request, exc: InvalidPreset) -> JSONResponse:
        duplicate = isinstance(exc, DuplicatePreset)
        detail = str(exc) if duplicate else "Check the highlighted fields."
        body = error_body(detail, "duplicate_preset" if duplicate else "invalid_preset")
        return JSONResponse(
            {**body, "errors": exc.errors, "error_codes": exc.codes}, status_code=409 if duplicate else 422
        )

    @app.exception_handler(PresetNotFound)
    async def preset_not_found(_: Request, exc: PresetNotFound) -> JSONResponse:
        return JSONResponse(error_body(str(exc), "preset_not_found", {"id": exc.preset_id}), status_code=404)

    @app.exception_handler(ConnectionNotFound)
    async def connection_not_found(_: Request, exc: ConnectionNotFound) -> JSONResponse:
        return JSONResponse(error_body(str(exc), "connection_not_found", {"id": exc.connection_id}), status_code=404)

    @app.exception_handler(StoreError)
    async def store_error(_: Request, exc: StoreError) -> JSONResponse:
        return JSONResponse(
            error_body(str(exc), "store_failed", {"path": str(exc.path), "reason": exc.reason}), status_code=500
        )

    @app.get("/api/docs", include_in_schema=False)
    async def api_docs() -> HTMLResponse:
        page = get_swagger_ui_html(openapi_url=app.openapi_url or "/api/openapi.json", title="LlamaBarn API")
        html = bytes(page.body).decode("utf-8").replace("</body>", f"{BACK_TO_APP}</body>", 1)
        return HTMLResponse(html)

    @app.get("/api/health", response_model=HealthResponse, tags=["status"])
    async def health(store: Store) -> HealthResponse:
        """LlamaBarn itself is up. Does not contact any Ollama server."""
        return HealthResponse(
            status="ok",
            app_version=__version__,
            connections=len(store.list()),
            local_ollama_url=app.state.local_ollama_url,
        )

    # --- connections ----------------------------------------------------------

    @app.get("/api/connections", response_model=ConnectionsResponse, tags=["connections"])
    async def list_connections(store: Store) -> ConnectionsResponse:
        """The saved Ollama servers, in the order they were added."""
        return ConnectionsResponse(connections=store.list())

    @app.post("/api/connections", response_model=PublicConnection, status_code=201, tags=["connections"])
    async def create_connection(body: ConnectionInput, store: Store) -> Connection:
        """Save a server. 409 if another one has the same URL or name, 422 if a field is wrong."""
        connection = store.create(body)
        logger.info("Added connection “%s” (%s)", connection.name, redact_url(connection.url))
        return connection

    @app.get(
        "/api/connections/export",
        response_model=ConnectionsResponse,
        tags=["connections"],
        responses={200: {"description": "A JSON file, in the format of connections.json"}},
    )
    async def export_connections(store: Store) -> JSONResponse:
        """Every saved server as a file to download, to keep or to import elsewhere.

        URL credentials are omitted. Enter them again after importing.
        """
        payload = ConnectionsResponse(connections=store.list()).model_dump(mode="json")
        day = datetime.now(timezone.utc).date().isoformat()
        return JSONResponse(
            payload,
            headers={
                "Content-Disposition": f'attachment; filename="llamabarn-connections-{day}.json"',
                "Cache-Control": "no-store",
            },
        )

    @app.post("/api/connections/import", response_model=ImportResponse, tags=["connections"])
    async def import_connections(body: ImportRequest, store: Store) -> ImportResponse:
        """Add the servers of an export file. Invalid entries and servers already saved are skipped."""
        report = store.import_entries(body.connections)
        if report.imported:
            logger.info(
                "Imported %d connection%s (%d skipped)",
                len(report.imported),
                "" if len(report.imported) == 1 else "s",
                len(report.skipped),
            )
        return ImportResponse(
            imported=report.imported,
            skipped=[SkippedConnection.from_entry(entry) for entry in report.skipped],
            connections=store.list(),
        )

    @app.get("/api/connections/status", response_model=StatusesResponse, tags=["connections"])
    async def connection_statuses(store: Store, http: Http) -> StatusesResponse:
        """Ask every saved server for its version at once, with a short timeout each."""
        connections = store.list()
        results = await asyncio.gather(*(probe(http, c.url, settings.health_timeout) for c in connections))
        return StatusesResponse(statuses=[node_status(c, r) for c, r in zip(connections, results, strict=True)])

    @app.post("/api/connections/test", response_model=TestResponse, tags=["connections"])
    async def test_connection(body: TestRequest, http: Http, store: Store) -> TestResponse:
        """Check that an Ollama server answers at this URL, without saving anything."""
        try:
            url = normalize_url(body.url)
        except ValueError as exc:
            problem = exc if isinstance(exc, FieldError) else FieldError("url_invalid", str(exc))
            raise InvalidConnection({"url": problem}) from None
        if body.connection_id:
            saved = saved_connection(body.connection_id, store)
            if url == redact_url(saved.url):
                url = saved.url
        result = await probe(http, url, settings.test_timeout)
        return TestResponse(
            ok=result.online,
            url=redact_url(url),
            version=result.version,
            error=result.error,
            hint=result.hint,
            error_code=result.error_code,
            error_params=result.error_params,
        )

    @app.get("/api/connections/{connection_id}", response_model=PublicConnection, tags=["connections"])
    async def get_connection(connection: Saved) -> Connection:
        """One saved server."""
        return connection

    @app.put("/api/connections/{connection_id}", response_model=PublicConnection, tags=["connections"])
    async def update_connection(
        connection_id: str, body: ConnectionInput, store: Store, clear_credentials: bool = False
    ) -> Connection:
        """Change a server. Its own URL and name don't count as duplicates."""
        connection = store.update(connection_id, body, clear_credentials=clear_credentials)
        logger.info("Updated connection “%s” (%s)", connection.name, redact_url(connection.url))
        return connection

    @app.delete("/api/connections/{connection_id}", response_model=DeletedResponse, tags=["connections"])
    async def delete_connection(connection_id: str, store: Store, benchmarks: Benchmarks) -> DeletedResponse:
        """Forget a server, and its benchmarks. Nothing changes on the server itself."""
        connection = store.delete(connection_id)
        benchmarks.remove_connection(connection.id)
        logger.info("Removed connection “%s”", connection.name)
        return DeletedResponse(status="deleted", id=connection.id)

    @app.get("/api/connections/{connection_id}/status", response_model=NodeStatus, tags=["connections"])
    async def connection_status(connection: Saved, http: Http) -> NodeStatus:
        """Whether this server answers, with the same short timeout."""
        return node_status(connection, await probe(http, connection.url, settings.health_timeout))

    @app.post("/api/connections/{connection_id}/wake", response_model=WakeResponse, tags=["connections"])
    async def wake_connection(connection: Saved, body: WakeRequest) -> WakeResponse:
        """Send a Wake-on-LAN magic packet to the server's MAC address (UDP port 9)."""
        del body  # only there to require a JSON request
        if not connection.mac_address:
            raise AppError(
                400,
                "wake_no_mac",
                f"{connection.name} has no MAC address. Add one to its connection to use Wake-on-LAN.",
                server=connection.name,
            )
        broadcast = connection.wol_broadcast or wol.DEFAULT_BROADCAST
        try:
            wol.send_magic_packet(connection.mac_address, broadcast)
        except OSError as exc:
            reason = str(exc.strerror or exc)
            raise AppError(
                500,
                "wake_failed",
                f"Couldn't send the Wake-on-LAN packet to {broadcast}: {reason}",
                broadcast=broadcast,
                detail=reason,
            ) from exc
        logger.info("Sent Wake-on-LAN to “%s” (%s via %s)", connection.name, connection.mac_address, broadcast)
        return WakeResponse(status="sent", mac_address=connection.mac_address, broadcast=broadcast, port=wol.WOL_PORT)

    # --- models on the selected server ----------------------------------------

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

    @app.post("/api/load", response_model=StatusResponse, tags=["memory"])
    async def load_model(body: LoadRequest, ollama: Ollama) -> StatusResponse:
        """Load a model into memory now, so the next request doesn't wait for it.

        It stays loaded for `keep_alive` after its last use. Loading a large model
        from disk can take minutes: this waits for up to five.
        """
        await ollama.load(body.model, ollama_keep_alive(body.keep_alive))
        logger.info("Loaded %s on %s (keep_alive %s)", body.model, ollama.name, body.keep_alive)
        return StatusResponse(status="loaded", model=body.model)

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
    async def tune_model(
        body: TuneRequest, ollama: Ollama, connection: Selected, benchmarks: Benchmarks
    ) -> StatusResponse:
        """Save a variant of a model with new parameters (no Modelfile involved)."""
        await ollama.create(body.to_create_payload())
        # A model saved over with other settings no longer runs at the speed measured.
        benchmarks.remove_model(connection.id, body.name)
        logger.info("Saved %s from %s on %s", body.name, body.model, ollama.name)
        return StatusResponse(status="created", model=body.name)

    @app.post("/api/models/copy", response_model=StatusResponse, tags=["models"])
    async def copy_model(
        body: CopyRequest, ollama: Ollama, connection: Selected, benchmarks: Benchmarks
    ) -> StatusResponse:
        """Save a model under another name as well. Instant, and it takes no extra disk space.

        The copy shares the files of the model: only a new name pointing at them
        is written. A model that already has the destination name is replaced.
        """
        if model_key(body.source) == model_key(body.destination):
            raise AppError(
                422,
                "copy_same_name",
                f"{body.destination} is the model's own name. Choose another one for the copy.",
                model=body.destination,
            )
        await ollama.copy(body.source, body.destination)
        # A model replaced by the copy no longer runs at the speed measured.
        benchmarks.remove_model(connection.id, body.destination)
        logger.info("Copied %s to %s on %s", body.source, body.destination, ollama.name)
        return StatusResponse(status="copied", model=body.destination)

    @app.delete("/api/models", response_model=StatusResponse, tags=["models"])
    async def delete_model(
        body: ModelRef, ollama: Ollama, connection: Selected, benchmarks: Benchmarks
    ) -> StatusResponse:
        """Delete a model and free its disk space. Its benchmark goes too."""
        await ollama.delete(body.model)
        benchmarks.remove_model(connection.id, body.model)
        logger.info("Deleted %s on %s", body.model, ollama.name)
        return StatusResponse(status="deleted", model=body.model)

    @app.get("/api/benchmarks", response_model=BenchmarksResponse, tags=["benchmarks"])
    async def list_benchmarks(connection: Selected, benchmarks: Benchmarks) -> BenchmarksResponse:
        """The last benchmark of each model on the server. Doesn't contact it."""
        return BenchmarksResponse(benchmarks=benchmarks.for_connection(connection.id))

    @app.post("/api/models/benchmark", response_model=Benchmark, tags=["benchmarks"])
    async def benchmark_model(
        body: ModelRef, ollama: Ollama, connection: Selected, benchmarks: Benchmarks, measuring: Measuring
    ) -> Benchmark:
        """Measure how fast the model generates, with a short fixed prompt (temperature 0, 64 tokens).

        Loads the model first if needed (the time it takes is part of the result),
        and leaves it loaded, without changing how long it stays. The result
        replaces the last one of the model and is kept in benchmarks.json.

        One benchmark at a time on each server, as two would slow each other
        down: 409 while another one runs there.
        """
        if connection.id in measuring:
            raise AppError(
                409,
                "benchmark_busy",
                f"A benchmark is already running on {connection.name}. Try again once it finishes.",
                server=connection.name,
            )
        measuring.add(connection.id)
        try:
            result = await run_benchmark(ollama, connection.id, body.model)
            benchmarks.save(result)
        finally:
            measuring.discard(connection.id)
        logger.info(
            "Benchmarked %s on %s: %.1f tokens/s, loaded in %.0f ms",
            body.model,
            ollama.name,
            result.gen_tok_s,
            result.load_ms,
        )
        return result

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
        logger.info("Pulling %s on %s", body.model, ollama.name)
        return StreamingResponse(
            pull_events(upstream, body.model),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            background=BackgroundTask(upstream.aclose),
        )

    # --- presets ----------------------------------------------------------------

    @app.get("/api/presets", response_model=PresetsResponse, tags=["presets"])
    async def list_presets(presets: Presets) -> PresetsResponse:
        """The tuner presets people saved, in the order they were saved. The built-in ones live in the UI."""
        return PresetsResponse(presets=presets.list())

    @app.post("/api/presets", response_model=Preset, status_code=201, tags=["presets"])
    async def create_preset(body: PresetInput, presets: Presets) -> Preset:
        """Save settings and a system prompt to apply to any model. 409 if another preset has the name."""
        preset = presets.create(body)
        logger.info("Saved preset “%s”", preset.name)
        return preset

    @app.put("/api/presets/{preset_id}", response_model=Preset, tags=["presets"])
    async def update_preset(preset_id: str, body: PresetInput, presets: Presets) -> Preset:
        """Change a preset. Its own name doesn't count as a duplicate."""
        preset = presets.update(preset_id, body)
        logger.info("Updated preset “%s”", preset.name)
        return preset

    @app.delete("/api/presets/{preset_id}", response_model=DeletedResponse, tags=["presets"])
    async def delete_preset(preset_id: str, presets: Presets) -> DeletedResponse:
        """Forget a preset. Models saved with it keep their settings."""
        preset = presets.delete(preset_id)
        logger.info("Removed preset “%s”", preset.name)
        return DeletedResponse(status="deleted", id=preset.id)

    # --- Hugging Face -----------------------------------------------------------

    @app.get("/api/huggingface/search", response_model=HuggingFaceSearchResponse, tags=["huggingface"])
    async def search_huggingface(
        http: Http,
        q: Annotated[str, Query(max_length=200, description="Words in the repository name, e.g. qwen3 8b")],
        limit: Annotated[int, Query(ge=1, le=50)] = 10,
    ) -> HuggingFaceSearchResponse:
        """GGUF repositories on Hugging Face, most downloaded first. Needs Internet access."""
        query = q.strip()
        if not query:
            return HuggingFaceSearchResponse(models=[])
        return await huggingface.search_models(http, query, limit)

    @app.get("/api/huggingface/files", response_model=HuggingFaceFilesResponse, tags=["huggingface"])
    async def huggingface_files(
        http: Http,
        repo: Annotated[str, Query(max_length=200, description="owner/name, e.g. unsloth/Qwen3-8B-GGUF")],
    ) -> HuggingFaceFilesResponse:
        """The GGUF quantizations of a repository, with their sizes and the name to pull them with."""
        return await huggingface.list_files(http, repo)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    async def unknown_api_route(path: str) -> None:
        raise AppError(404, "unknown_endpoint", f"Unknown API endpoint: /api/{path}", path=f"/api/{path}")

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
