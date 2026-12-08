"""Tuner presets people save, kept in DATA_DIR/presets.json.

The three built-in presets (Coding, Reasoning, Compact / Fast) live in the web
UI; only the ones people save are stored here. Like connections.json, the file
is rewritten atomically on every change, and a file that cannot be used is kept
as presets.json.bak rather than lost.
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import shutil
import threading
import uuid
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .errors import FieldError, InvalidFields
from .schemas import TuneParameters
from .storage import StoreError, write_json_atomically

logger = logging.getLogger("llamabarn")

NAME_MAX = 40
DESCRIPTION_MAX = 120
SYSTEM_MAX = 100_000
FIELDS = ("name", "description", "parameters", "system")


class Preset(BaseModel):
    """Settings saved to apply to any model in the tuner."""

    id: str
    name: str
    description: str | None = None
    parameters: TuneParameters = Field(default_factory=TuneParameters)
    system: str | None = Field(
        default=None, description="A system prompt to put in the tuner; null leaves the model's own alone"
    )


class PresetInput(BaseModel):
    """What the UI sends to save or change a preset. Checked by `clean_preset`."""

    model_config = ConfigDict(extra="forbid")

    name: str = ""
    description: str | None = None
    parameters: TuneParameters = Field(default_factory=TuneParameters)
    system: str | None = Field(default=None, max_length=SYSTEM_MAX)


class PresetsResponse(BaseModel):
    presets: list[Preset]


class InvalidPreset(InvalidFields):
    """Some fields of a preset are wrong."""


class DuplicatePreset(InvalidPreset):
    """Another preset already has this name."""


class PresetNotFound(Exception):
    def __init__(self, preset_id: str) -> None:
        super().__init__(f"There is no preset with id {preset_id}.")
        self.preset_id = preset_id


# --- normalization ----------------------------------------------------------


def normalize_name(raw: str | None) -> str:
    value = " ".join((raw or "").split())
    if not value:
        raise FieldError("preset_name_required", "Give the preset a name.")
    if len(value) > NAME_MAX:
        raise FieldError("name_too_long", f"Keep the name to {NAME_MAX} characters or fewer.", max=NAME_MAX)
    if not value.isprintable():
        raise FieldError("name_invisible", "Use only visible characters in the name.")
    return value


def normalize_description(raw: str | None) -> str | None:
    """One line: runs of spaces and line breaks become one space. Blank means none."""
    value = " ".join((raw or "").split())
    if not value:
        return None
    if len(value) > DESCRIPTION_MAX:
        raise FieldError(
            "description_too_long",
            f"Keep the description to {DESCRIPTION_MAX} characters or fewer.",
            max=DESCRIPTION_MAX,
        )
    if not value.isprintable():
        raise FieldError("description_invisible", "Use only visible characters in the description.")
    return value


def normalize_system(raw: str | None) -> str | None:
    """Kept as written. A blank prompt means the preset leaves the model's own alone."""
    return raw if raw is not None and raw.strip() else None


def clean_preset(data: PresetInput) -> dict[str, Any]:
    """Normalized fields, or InvalidPreset listing every field that is wrong."""
    values: dict[str, Any] = {"parameters": data.parameters, "system": normalize_system(data.system)}
    problems: dict[str, FieldError] = {}
    for field, normalize in (("name", normalize_name), ("description", normalize_description)):
        try:
            values[field] = normalize(getattr(data, field))
        except FieldError as exc:
            problems[field] = exc
    if not data.parameters.model_dump(exclude_none=True) and values["system"] is None:
        problems["parameters"] = FieldError("preset_empty", "A preset needs at least one setting or a system prompt.")
    if problems:
        raise InvalidPreset(problems)
    return values


def find_duplicate(name: str, saved: list[Preset], exclude: str | None = None) -> dict[str, FieldError]:
    """A problem for a name another preset already has (names ignore case)."""
    wanted = name.casefold()
    for other in saved:
        if other.id != exclude and other.name.casefold() == wanted:
            return {
                "name": FieldError(
                    "preset_name_duplicate", f"There's already a preset named “{other.name}”.", name=other.name
                )
            }
    return {}


# --- the file ---------------------------------------------------------------


class PresetStore:
    """The saved presets, held in memory and written through to a JSON file.

    The file is only created when the first preset is saved.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self._items: list[Preset] = []
        self._lock = threading.RLock()

    def list(self) -> list[Preset]:
        return list(self._items)

    def get(self, preset_id: str) -> Preset | None:
        return next((item for item in self._items if item.id == preset_id), None)

    def load(self) -> None:
        """Read the file. Entries that cannot be used are left out, and the original is kept as .bak."""
        with self._lock:
            self._items = []
            try:
                text = self.path.read_text(encoding="utf-8")
            except FileNotFoundError:
                return
            except OSError as exc:
                logger.error("Cannot read %s (%s): starting with no presets", self.path, exc.strerror or exc)
                return
            if not text.strip():
                return
            try:
                data = json.loads(text)
            except ValueError as exc:
                self._set_aside(f"it is not valid JSON ({exc})")
                return
            entries = data.get("presets") if isinstance(data, dict) else data
            if not isinstance(entries, list):
                self._set_aside("it has no list of presets")
                return

            items: list[Preset] = []
            changed = False
            for index, entry in enumerate(entries):
                try:
                    item, fixed = self._from_file(entry, items)
                except (InvalidPreset, ValidationError, TypeError, ValueError) as exc:
                    logger.warning("Skipping preset #%d in %s: %s", index + 1, self.path, exc)
                    changed = True
                    continue
                items.append(item)
                changed = changed or fixed
            self._items = items
            if changed:
                with contextlib.suppress(OSError):
                    shutil.copyfile(self.path, self._backup_path)
                    logger.warning("Kept the original file as %s", self._backup_path)
                try:
                    self._write(items)
                except StoreError as exc:
                    logger.error("%s", exc)

    def create(self, data: PresetInput) -> Preset:
        fields = clean_preset(data)
        with self._lock:
            duplicate = find_duplicate(fields["name"], self._items)
            if duplicate:
                raise DuplicatePreset(duplicate)
            preset = Preset(id=self._new_id(self._items), **fields)
            items = [*self._items, preset]
            self._write(items)
            self._items = items
            return preset

    def update(self, preset_id: str, data: PresetInput) -> Preset:
        with self._lock:
            if self.get(preset_id) is None:
                raise PresetNotFound(preset_id)
            fields = clean_preset(data)
            duplicate = find_duplicate(fields["name"], self._items, exclude=preset_id)
            if duplicate:
                raise DuplicatePreset(duplicate)
            preset = Preset(id=preset_id, **fields)
            items = [preset if item.id == preset_id else item for item in self._items]
            self._write(items)
            self._items = items
            return preset

    def delete(self, preset_id: str) -> Preset:
        with self._lock:
            preset = self.get(preset_id)
            if preset is None:
                raise PresetNotFound(preset_id)
            items = [item for item in self._items if item.id != preset_id]
            self._write(items)
            self._items = items
            return preset

    # --- helpers --------------------------------------------------------------

    @property
    def _backup_path(self) -> Path:
        return self.path.with_name(f"{self.path.name}.bak")

    @staticmethod
    def _new_id(taken: list[Preset]) -> str:
        while True:
            candidate = str(uuid.uuid4())
            if all(item.id != candidate for item in taken):
                return candidate

    def _from_file(self, entry: Any, taken: list[Preset]) -> tuple[Preset, bool]:
        if not isinstance(entry, dict):
            raise TypeError("expected an object")
        fixed = False
        raw = {key: entry[key] for key in FIELDS if key in entry}
        parameters = raw.get("parameters")
        if isinstance(parameters, dict):
            # A setting this version doesn't know (from a newer one) is dropped, not the whole preset.
            known = {key: value for key, value in parameters.items() if key in TuneParameters.model_fields}
            fixed = len(known) != len(parameters)
            raw["parameters"] = known
        fields = clean_preset(PresetInput.model_validate(raw))
        duplicate = find_duplicate(fields["name"], taken)
        if duplicate:
            raise InvalidPreset(duplicate)
        raw_id = entry.get("id")
        if isinstance(raw_id, str) and raw_id.strip() and all(item.id != raw_id.strip() for item in taken):
            return Preset(id=raw_id.strip(), **fields), fixed or raw_id != raw_id.strip()
        return Preset(id=self._new_id(taken), **fields), True

    def _set_aside(self, reason: str) -> None:
        try:
            os.replace(self.path, self._backup_path)
        except OSError as exc:
            logger.error("Cannot use %s (%s) nor move it aside: %s", self.path, reason, exc)
            return
        logger.error("Cannot use %s: %s. Moved it to %s and started with no presets.", self.path, reason, self._backup_path)

    def _write(self, items: list[Preset]) -> None:
        write_json_atomically(self.path, {"presets": [item.model_dump(exclude_none=True) for item in items]})
