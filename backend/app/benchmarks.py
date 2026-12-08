"""One-click benchmarks: how fast a model generates on a server, and how long it took to load.

The last result of each model on each server is kept in DATA_DIR/benchmarks.json,
written atomically like connections.json. There is no database.
"""

from __future__ import annotations

import json
import logging
import math
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from .errors import AppError
from .ollama_client import BENCHMARK_TIMEOUT, OllamaClient, OllamaError
from .schemas import Benchmark, RunningModel
from .storage import StoreError, write_json_atomically

logger = logging.getLogger("llamabarn")

# Short and deterministic (temperature 0) so that runs compare, and long enough
# to need all 64 tokens.
BENCHMARK_PROMPT = "Write the numbers from one to one hundred in words, separated by commas."
BENCHMARK_OPTIONS: dict[str, Any] = {"temperature": 0, "num_predict": 64}


def model_key(name: str) -> str:
    """Ollama compares names case-insensitively, with `latest` as the implicit tag."""
    lower = name.strip().lower()
    return lower if ":" in lower.rsplit("/", 1)[-1] else f"{lower}:latest"


def benchmark_prompt() -> str:
    """The fixed prompt, after a mark that changes every run.

    While a model stays loaded, Ollama reuses what it read of the previous prompt.
    The same prompt again would be read in a single token, and its speed would
    mean nothing: the mark in front makes it read the whole prompt each time.
    """
    return f"[{secrets.token_hex(4)}] {BENCHMARK_PROMPT}"


async def run_benchmark(ollama: OllamaClient, connection_id: str, model: str) -> Benchmark:
    """Have the model write a short, fixed answer and read the speeds from Ollama's timings.

    The model is loaded first if it isn't (that time is part of the result) and
    stays loaded afterwards, as after any request.
    """
    payload: dict[str, Any] = {
        "model": model,
        "prompt": benchmark_prompt(),
        "stream": False,
        "options": dict(BENCHMARK_OPTIONS),
    }
    keep_alive = await current_keep_alive(ollama, model)
    if keep_alive is not None:
        payload["keep_alive"] = keep_alive
    try:
        data = await ollama.generate(payload, timeout=BENCHMARK_TIMEOUT)
    except OllamaError as exc:
        if exc.status_code == 400 and "does not support generate" in exc.message:
            raise AppError(
                400,
                "benchmark_unsupported",
                f"{model} doesn't generate text (it's an embedding model), so there is no speed to measure.",
                model=model,
            ) from exc
        raise
    return measure(data, connection_id=connection_id, model=model, now=datetime.now(timezone.utc))


async def current_keep_alive(ollama: OllamaClient, model: str) -> int | None:
    """What keeps the model loaded now, so that the benchmark doesn't change it.

    Each request sets how long the model stays loaded, to the server's default
    when it says nothing: a model pinned in memory would be unpinned. None when
    the model isn't loaded, and the default can apply.
    """
    now = datetime.now(timezone.utc)
    for data in await ollama.running():
        running = RunningModel.from_ollama(data, now)
        if model_key(running.name) != model_key(model):
            continue
        if running.keep_alive_forever:
            return -1
        if running.expires_in is not None and running.expires_in > 0:
            return math.ceil(running.expires_in)
        return None
    return None


def measure(data: dict[str, Any], *, connection_id: str, model: str, now: datetime) -> Benchmark:
    """Speeds and times from the counts and durations (in nanoseconds) of a generate answer."""
    eval_count = _count(data.get("eval_count"))
    gen_tok_s = _per_second(eval_count, _nanoseconds(data.get("eval_duration")))
    if gen_tok_s is None:
        raise AppError(
            502,
            "benchmark_no_tokens",
            f"{model} didn't generate any token, so there is no speed to measure.",
            model=model,
        )
    return Benchmark(
        connection_id=connection_id,
        model=model,
        gen_tok_s=gen_tok_s,
        prompt_tok_s=_per_second(_count(data.get("prompt_eval_count")), _nanoseconds(data.get("prompt_eval_duration"))),
        load_ms=_milliseconds(data.get("load_duration")),
        eval_count=eval_count,
        total_ms=_milliseconds(data.get("total_duration")),
        measured_at=now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
    )


def _count(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _nanoseconds(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return 0.0
    return max(float(value), 0.0)


def _per_second(count: int, nanoseconds: float) -> float | None:
    if count <= 0 or nanoseconds <= 0:
        return None
    return round(count / (nanoseconds / 1e9), 2)


def _milliseconds(value: Any) -> float:
    return round(_nanoseconds(value) / 1e6, 1)


class BenchmarkStore:
    """The last benchmark of each model on each server, held in memory and written through to a JSON file.

    The results are worth keeping, not worth failing for: when the file can't be
    written they stay in memory until LlamaBarn stops, and the error is logged.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self._items: dict[tuple[str, str], Benchmark] = {}
        self._lock = threading.Lock()

    def load(self) -> None:
        """Read the file. Records that can't be used are left out."""
        with self._lock:
            self._items = {}
            try:
                text = self.path.read_text(encoding="utf-8")
            except FileNotFoundError:
                return
            except OSError as exc:
                logger.error("Cannot read %s (%s): starting with no benchmarks", self.path, exc.strerror or exc)
                return
            if not text.strip():
                return
            try:
                data = json.loads(text)
            except ValueError as exc:
                logger.warning("Ignoring %s, which is not valid JSON (%s): the next benchmark replaces it", self.path, exc)
                return
            entries = data.get("benchmarks") if isinstance(data, dict) else None
            if not isinstance(entries, list):
                logger.warning("Ignoring %s, which has no list of benchmarks: the next benchmark replaces it", self.path)
                return
            skipped = 0
            for entry in entries:
                try:
                    item = Benchmark.model_validate(entry)
                except ValidationError:
                    skipped += 1
                    continue
                self._items[(item.connection_id, model_key(item.model))] = item
            if skipped:
                logger.warning("Skipped %d unusable benchmark%s in %s", skipped, "" if skipped == 1 else "s", self.path)

    def for_connection(self, connection_id: str) -> list[Benchmark]:
        with self._lock:
            found = [item for (owner, _), item in self._items.items() if owner == connection_id]
        return sorted(found, key=lambda item: model_key(item.model))

    def save(self, benchmark: Benchmark) -> None:
        """Keep a result, in place of the last one of the same model on the same server."""
        with self._lock:
            self._items[(benchmark.connection_id, model_key(benchmark.model))] = benchmark
            self._write()

    def remove_model(self, connection_id: str, model: str) -> bool:
        """Forget a model's result: it was deleted, or replaced by a variant with other settings."""
        with self._lock:
            if self._items.pop((connection_id, model_key(model)), None) is None:
                return False
            self._write()
            return True

    def remove_connection(self, connection_id: str) -> int:
        """Forget every result of a server that was removed."""
        with self._lock:
            keys = [key for key in self._items if key[0] == connection_id]
            for key in keys:
                del self._items[key]
            if keys:
                self._write()
            return len(keys)

    def _write(self) -> None:
        items = sorted(self._items.items())
        try:
            write_json_atomically(self.path, {"benchmarks": [item.model_dump() for _, item in items]})
        except StoreError as exc:
            logger.error("%s: the benchmarks are only kept until LlamaBarn stops", exc)
