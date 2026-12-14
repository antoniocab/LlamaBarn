"""LlamaBarn's JSON files in DATA_DIR. There is no database: each change rewrites a file atomically."""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
from pathlib import Path
from typing import Any


class StoreError(Exception):
    """A file in DATA_DIR (connections.json, benchmarks.json, presets.json) could not be written."""

    def __init__(self, path: Path, reason: str) -> None:
        super().__init__(f"Couldn't save {path}: {reason}")
        self.path = path
        self.reason = reason


def write_json_atomically(path: Path, payload: Any, mode: int = 0o644) -> None:
    """Replace the file with `payload` as JSON: whoever reads it gets the old content or the new, never half.

    The text goes to a temporary file in the same folder, is flushed to disk,
    gets the permissions `mode`, and takes the file's place in a single rename.
    Raises StoreError.
    """
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    write_text_atomically(path, text, mode)


def write_text_atomically(path: Path, text: str, mode: int) -> None:
    """Also used for backups that must preserve the original file contents."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}-", suffix=".tmp")
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as file:
                file.write(text)
                file.flush()
                os.fsync(file.fileno())
            os.chmod(temporary, mode)
            os.replace(temporary, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(temporary)
            raise
    except OSError as exc:
        raise StoreError(path, str(exc.strerror or exc)) from exc
