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
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__, wol
from .config import Settings
from .connections import (
    Connection,
    ConnectionInput,
    ConnectionNotFound,
    ConnectionStore,
    DuplicateConnection,
    InvalidConnection,
    StoreError,
    normalize_url,
    redact_url,
)
from .ollama_client import DEFAULT_TIMEOUT, OllamaClient, OllamaError, OllamaUnavailable, parse_time
from .probe import ProbeResult, probe
from .schemas import (
    ConnectionsResponse,
    DeletedResponse,
    HealthResponse,
    LocalModel,
    ModelDetails,
    ModelRef,
    ModelsResponse,
    NodeStatus,
    RunningModel,
    RunningModelsResponse,
    StatusesResponse,
    StatusResponse,
    TestRequest,
    TestResponse,
    TuneRequest,
    WakeRequest,
    WakeResponse,
)

logger = logging.getLogger("llamabarn")

# While a pull is silent (Ollama hashing a large blob, for instance), send an SSE
# comment this often so that reverse proxies do not drop the connection.
PULL_HEARTBEAT_SECONDS = 15.0

NO_CONNECTIONS = "No Ollama server is set up yet. Add a connection first."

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


def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


Store = Annotated[ConnectionStore, Depends(get_store)]
Http = Annotated[httpx.AsyncClient, Depends(get_http)]


def selected_connection(
    store: Store,
    connection_id: Annotated[
        str | None, Query(description="The saved Ollama server to work on (an id from /api/connections)")
    ] = None,
) -> Connection:
    """The server a model operation is for, named by the `connection_id` query parameter."""
    if store.is_empty:
        raise HTTPException(status_code=400, detail=NO_CONNECTIONS)
    if not connection_id:
        raise HTTPException(status_code=400, detail="Choose an Ollama server: add ?connection_id=… to the request.")
    connection = store.get(connection_id)
    if connection is None:
        raise HTTPException(status_code=404, detail=f"There is no connection with id {connection_id}.")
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
Saved = Annotated[Connection, Depends(saved_connection)]


def node_status(connection: Connection, result: ProbeResult) -> NodeStatus:
    return NodeStatus(
        id=connection.id, online=result.online, version=result.version, error=result.error, hint=result.hint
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
        store = ConnectionStore(settings.connections_file)
        store.load()
        store.seed(settings.ollama_url, settings.chat_url)
        app.state.store = store
        app.state.http = httpx.AsyncClient(timeout=DEFAULT_TIMEOUT, transport=transport)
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

    @app.exception_handler(OllamaUnavailable)
    async def ollama_unavailable(_: Request, exc: OllamaUnavailable) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=504 if exc.timed_out else 502)

    @app.exception_handler(OllamaError)
    async def ollama_error(_: Request, exc: OllamaError) -> JSONResponse:
        # Ollama's 4xx answers (unknown model, invalid name...) are meaningful to
        # the user; a 5xx is an upstream failure.
        status = exc.status_code if 400 <= exc.status_code < 500 else 502
        return JSONResponse({"detail": exc.message}, status_code=status)

    @app.exception_handler(InvalidConnection)
    async def invalid_connection(_: Request, exc: InvalidConnection) -> JSONResponse:
        # Field by field, so the form can show each message next to its field.
        duplicate = isinstance(exc, DuplicateConnection)
        detail = str(exc) if duplicate else "Check the highlighted fields."
        return JSONResponse({"detail": detail, "errors": exc.errors}, status_code=409 if duplicate else 422)

    @app.exception_handler(ConnectionNotFound)
    async def connection_not_found(_: Request, exc: ConnectionNotFound) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(StoreError)
    async def store_error(_: Request, exc: StoreError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=500)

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
            local_ollama_url=settings.local_ollama_url,
        )

    # --- connections ----------------------------------------------------------

    @app.get("/api/connections", response_model=ConnectionsResponse, tags=["connections"])
    async def list_connections(store: Store) -> ConnectionsResponse:
        """The saved Ollama servers, in the order they were added."""
        return ConnectionsResponse(connections=store.list())

    @app.post("/api/connections", response_model=Connection, status_code=201, tags=["connections"])
    async def create_connection(body: ConnectionInput, store: Store) -> Connection:
        """Save a server. 409 if another one has the same URL or name, 422 if a field is wrong."""
        connection = store.create(body)
        logger.info("Added connection “%s” (%s)", connection.name, redact_url(connection.url))
        return connection

    @app.get("/api/connections/status", response_model=StatusesResponse, tags=["connections"])
    async def connection_statuses(store: Store, http: Http) -> StatusesResponse:
        """Ask every saved server for its version at once, with a short timeout each."""
        connections = store.list()
        results = await asyncio.gather(*(probe(http, c.url, settings.health_timeout) for c in connections))
        return StatusesResponse(statuses=[node_status(c, r) for c, r in zip(connections, results, strict=True)])

    @app.post("/api/connections/test", response_model=TestResponse, tags=["connections"])
    async def test_connection(body: TestRequest, http: Http) -> TestResponse:
        """Check that an Ollama server answers at this URL, without saving anything."""
        try:
            url = normalize_url(body.url)
        except ValueError as exc:
            raise InvalidConnection({"url": str(exc)}) from None
        result = await probe(http, url, settings.test_timeout)
        return TestResponse(ok=result.online, url=url, version=result.version, error=result.error, hint=result.hint)

    @app.get("/api/connections/{connection_id}", response_model=Connection, tags=["connections"])
    async def get_connection(connection: Saved) -> Connection:
        """One saved server."""
        return connection

    @app.put("/api/connections/{connection_id}", response_model=Connection, tags=["connections"])
    async def update_connection(connection_id: str, body: ConnectionInput, store: Store) -> Connection:
        """Change a server. Its own URL and name don't count as duplicates."""
        connection = store.update(connection_id, body)
        logger.info("Updated connection “%s” (%s)", connection.name, redact_url(connection.url))
        return connection

    @app.delete("/api/connections/{connection_id}", response_model=DeletedResponse, tags=["connections"])
    async def delete_connection(connection_id: str, store: Store) -> DeletedResponse:
        """Forget a server. Nothing changes on the server itself."""
        connection = store.delete(connection_id)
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
            raise HTTPException(
                status_code=400,
                detail=f"{connection.name} has no MAC address. Add one to its connection to use Wake-on-LAN.",
            )
        broadcast = connection.wol_broadcast or wol.DEFAULT_BROADCAST
        try:
            wol.send_magic_packet(connection.mac_address, broadcast)
        except OSError as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Couldn't send the Wake-on-LAN packet to {broadcast}: {exc.strerror or exc}",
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
        logger.info("Saved %s from %s on %s", body.name, body.model, ollama.name)
        return StatusResponse(status="created", model=body.name)

    @app.delete("/api/models", response_model=StatusResponse, tags=["models"])
    async def delete_model(body: ModelRef, ollama: Ollama) -> StatusResponse:
        """Delete a model and free its disk space."""
        await ollama.delete(body.model)
        logger.info("Deleted %s on %s", body.model, ollama.name)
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
        logger.info("Pulling %s on %s", body.model, ollama.name)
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
