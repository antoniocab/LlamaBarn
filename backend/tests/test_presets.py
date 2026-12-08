"""Custom tuner presets: checks, presets.json, and the CRUD endpoints."""

from __future__ import annotations

import json
import os
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.presets import PresetStore

MakeClient = Callable[..., TestClient]


def preset(**changes: Any) -> dict[str, Any]:
    return {
        "name": "Long answers",
        "description": "For essays",
        "parameters": {"num_ctx": 65536, "temperature": 0.3},
        "system": "Answer in detail.",
        **changes,
    }


def saved_file(data_dir: Path) -> list[dict[str, Any]]:
    return json.loads((data_dir / "presets.json").read_text())["presets"]


def test_there_are_none_at_first_and_no_file(empty_client: TestClient, data_dir: Path) -> None:
    response = empty_client.get("/api/presets")

    assert response.status_code == 200
    assert response.json() == {"presets": []}
    assert not (data_dir / "presets.json").exists()


def test_a_new_preset_is_normalized_and_saved(empty_client: TestClient, data_dir: Path) -> None:
    response = empty_client.post(
        "/api/presets",
        json=preset(name="  Long   answers ", description=" For  long\n essays ", parameters={"num_ctx": 65536, "num_gpu": -1}),
    )

    assert response.status_code == 201
    created = response.json()
    assert uuid.UUID(created["id"])
    assert created["name"] == "Long answers"
    assert created["description"] == "For long essays"
    assert created["system"] == "Answer in detail."
    assert {key: value for key, value in created["parameters"].items() if value is not None} == {
        "num_ctx": 65536,
        "num_gpu": -1,
    }
    assert empty_client.get("/api/presets").json() == {"presets": [created]}
    # Only the values that are set go to the file.
    assert saved_file(data_dir) == [
        {
            "id": created["id"],
            "name": "Long answers",
            "description": "For long essays",
            "parameters": {"num_ctx": 65536, "num_gpu": -1},
            "system": "Answer in detail.",
        }
    ]


def test_presets_dont_need_any_server(empty_client: TestClient) -> None:
    assert empty_client.get("/api/connections").json() == {"connections": []}

    assert empty_client.post("/api/presets", json=preset()).status_code == 201


def test_presets_survive_a_restart(make_client: MakeClient) -> None:
    created = make_client().post("/api/presets", json=preset()).json()

    assert make_client().get("/api/presets").json() == {"presets": [created]}


def test_presets_are_listed_in_the_order_they_were_saved(empty_client: TestClient) -> None:
    for name in ("Zeta", "alpha", "Mu"):
        empty_client.post("/api/presets", json=preset(name=name))

    assert [p["name"] for p in empty_client.get("/api/presets").json()["presets"]] == ["Zeta", "alpha", "Mu"]


@pytest.mark.parametrize(
    ("changes", "kept"),
    [
        # Blank: the preset leaves the model's own prompt alone.
        ({"system": "  \n "}, None),
        ({"system": None}, None),
        # Otherwise it is kept as written, line breaks and spaces included.
        ({"system": "  Be terse.\nNo lists. "}, "  Be terse.\nNo lists. "),
    ],
)
def test_the_system_prompt_is_optional(empty_client: TestClient, changes: dict[str, Any], kept: str | None) -> None:
    created = empty_client.post("/api/presets", json=preset(**changes)).json()

    assert created["system"] == kept


def test_a_blank_description_is_none(empty_client: TestClient, data_dir: Path) -> None:
    created = empty_client.post("/api/presets", json=preset(description="   ")).json()

    assert created["description"] is None
    assert "description" not in saved_file(data_dir)[0]


def test_a_system_prompt_alone_makes_a_preset(empty_client: TestClient) -> None:
    response = empty_client.post("/api/presets", json=preset(parameters={}, system="Reply in Spanish."))

    assert response.status_code == 201


@pytest.mark.parametrize(
    ("changes", "field", "problem"),
    [
        ({"name": ""}, "name", {"code": "preset_name_required", "params": {}}),
        ({"name": " \n "}, "name", {"code": "preset_name_required", "params": {}}),
        ({"name": "x" * 41}, "name", {"code": "name_too_long", "params": {"max": 40}}),
        ({"name": "Zero​width"}, "name", {"code": "name_invisible", "params": {}}),
        ({"description": "x" * 121}, "description", {"code": "description_too_long", "params": {"max": 120}}),
        ({"description": "Bell\x07"}, "description", {"code": "description_invisible", "params": {}}),
        ({"parameters": {}, "system": None}, "parameters", {"code": "preset_empty", "params": {}}),
        ({"parameters": {"temperature": None}, "system": " "}, "parameters", {"code": "preset_empty", "params": {}}),
    ],
)
def test_wrong_fields_are_reported_one_by_one(
    empty_client: TestClient, data_dir: Path, changes: dict[str, Any], field: str, problem: dict[str, Any]
) -> None:
    response = empty_client.post("/api/presets", json=preset(**changes))

    assert response.status_code == 422
    body = response.json()
    assert body["code"] == "invalid_preset"
    assert body["detail"] == "Check the highlighted fields."
    assert body["error_codes"] == {field: problem}
    assert set(body["errors"]) == {field}
    assert not (data_dir / "presets.json").exists()


def test_every_wrong_field_is_reported_at_once(empty_client: TestClient) -> None:
    response = empty_client.post("/api/presets", json={"name": "", "description": "x" * 200})

    assert set(response.json()["error_codes"]) == {"name", "description", "parameters"}


@pytest.mark.parametrize(
    "body",
    [
        preset(parameters={"temperature": 6}),
        preset(parameters={"num_ctx": 0}),
        preset(parameters={"mirostat": 2}),
        preset(id="mine"),
        preset(system="x" * 100_001),
        preset(name=42),
        [preset()],
    ],
)
def test_requests_the_api_cannot_read_are_refused(empty_client: TestClient, data_dir: Path, body: Any) -> None:
    response = empty_client.post("/api/presets", json=body)

    assert response.status_code == 422
    assert not (data_dir / "presets.json").exists()


@pytest.mark.parametrize("headers", [{"content-type": "text/plain"}, {}])
def test_saving_needs_a_json_content_type(empty_client: TestClient, data_dir: Path, headers: dict[str, str]) -> None:
    """Another site can POST text/plain or untyped bodies without a CORS preflight; they must not save."""
    response = empty_client.post("/api/presets", content=json.dumps(preset()), headers=headers)

    assert response.status_code == 422
    assert not (data_dir / "presets.json").exists()


def test_names_are_unique_ignoring_case(empty_client: TestClient) -> None:
    empty_client.post("/api/presets", json=preset(name="Long answers"))

    response = empty_client.post("/api/presets", json=preset(name="LONG   answers"))

    assert response.status_code == 409
    body = response.json()
    assert body["code"] == "duplicate_preset"
    assert body["detail"] == "There's already a preset named “Long answers”."
    assert body["error_codes"] == {"name": {"code": "preset_name_duplicate", "params": {"name": "Long answers"}}}
    assert len(empty_client.get("/api/presets").json()["presets"]) == 1


def test_a_preset_can_be_changed(empty_client: TestClient, data_dir: Path) -> None:
    created = empty_client.post("/api/presets", json=preset()).json()

    response = empty_client.put(
        f"/api/presets/{created['id']}",
        json=preset(name="LONG ANSWERS", description=None, parameters={"temperature": 0.9}, system=None),
    )

    assert response.status_code == 200
    changed = response.json()
    assert changed["id"] == created["id"]
    assert changed["name"] == "LONG ANSWERS"  # its own name, in other case, is no duplicate
    assert changed["description"] is None
    assert changed["system"] is None
    assert changed["parameters"]["temperature"] == 0.9
    assert changed["parameters"]["num_ctx"] is None
    assert saved_file(data_dir) == [{"id": created["id"], "name": "LONG ANSWERS", "parameters": {"temperature": 0.9}}]


def test_a_change_cannot_take_another_presets_name(empty_client: TestClient) -> None:
    empty_client.post("/api/presets", json=preset(name="Coding long"))
    second = empty_client.post("/api/presets", json=preset(name="Chat")).json()

    response = empty_client.put(f"/api/presets/{second['id']}", json=preset(name="coding long"))

    assert response.status_code == 409
    assert response.json()["error_codes"]["name"]["code"] == "preset_name_duplicate"


def test_a_change_is_checked_like_a_new_preset(empty_client: TestClient) -> None:
    created = empty_client.post("/api/presets", json=preset()).json()

    response = empty_client.put(f"/api/presets/{created['id']}", json=preset(name=""))

    assert response.status_code == 422
    assert empty_client.get("/api/presets").json() == {"presets": [created]}


def test_a_preset_can_be_deleted(empty_client: TestClient, data_dir: Path) -> None:
    first = empty_client.post("/api/presets", json=preset(name="First")).json()
    second = empty_client.post("/api/presets", json=preset(name="Second")).json()

    response = empty_client.delete(f"/api/presets/{first['id']}")

    assert response.status_code == 200
    assert response.json() == {"status": "deleted", "id": first["id"]}
    assert empty_client.get("/api/presets").json() == {"presets": [second]}
    assert [p["id"] for p in saved_file(data_dir)] == [second["id"]]


@pytest.mark.parametrize(("method", "body"), [("PUT", preset()), ("DELETE", None)])
def test_an_unknown_preset_is_a_404(empty_client: TestClient, method: str, body: dict[str, Any] | None) -> None:
    response = empty_client.request(method, "/api/presets/nope", json=body)

    assert response.status_code == 404
    assert response.json() == {
        "detail": "There is no preset with id nope.",
        "code": "preset_not_found",
        "params": {"id": "nope"},
    }


@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root can write anywhere")
def test_a_failed_save_changes_nothing(empty_client: TestClient, data_dir: Path) -> None:
    created = empty_client.post("/api/presets", json=preset()).json()
    data_dir.chmod(0o500)
    try:
        added = empty_client.post("/api/presets", json=preset(name="Another"))
        removed = empty_client.delete(f"/api/presets/{created['id']}")
        listed = empty_client.get("/api/presets").json()
    finally:
        data_dir.chmod(0o755)

    assert added.status_code == 500
    assert added.json()["code"] == "store_failed"
    assert added.json()["params"] == {"path": str(data_dir / "presets.json"), "reason": "Permission denied"}
    assert removed.status_code == 500
    assert listed == {"presets": [created]}
    assert not list(data_dir.glob(".presets-*"))


# --- reading presets.json ----------------------------------------------------------


def write_file(data_dir: Path, content: str) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "presets.json").write_text(content)


def loaded(data_dir: Path) -> PresetStore:
    store = PresetStore(data_dir / "presets.json")
    store.load()
    return store


@pytest.mark.parametrize("content", ["{not json", '{"presets": "none"}', "42"])
def test_an_unusable_file_is_kept_aside(data_dir: Path, content: str) -> None:
    write_file(data_dir, content)

    assert loaded(data_dir).list() == []
    assert (data_dir / "presets.json.bak").read_text() == content
    assert not (data_dir / "presets.json").exists()


@pytest.mark.parametrize("content", ["", "  \n", "[]", '{"presets": []}'])
def test_an_empty_file_means_no_presets(data_dir: Path, content: str) -> None:
    write_file(data_dir, content)

    assert loaded(data_dir).list() == []
    assert not (data_dir / "presets.json.bak").exists()


def test_unusable_entries_are_dropped_and_the_original_kept(data_dir: Path) -> None:
    original = json.dumps(
        {
            "presets": [
                {"id": "a", "name": "Coding  long", "parameters": {"num_ctx": 32768}},
                {"id": "b", "name": "", "parameters": {"num_ctx": 32768}},
                {"id": "c", "name": "coding long", "parameters": {"temperature": 0.1}},  # same name as "a"
                {"id": "d", "name": "Too hot", "parameters": {"temperature": 9}},
                {"id": "a", "name": "Same id", "system": "Be brief."},
                "not an object",
            ]
        }
    )
    write_file(data_dir, original)

    presets = loaded(data_dir).list()

    assert [(p.name, p.parameters.num_ctx, p.system) for p in presets] == [
        ("Coding long", 32768, None),
        ("Same id", None, "Be brief."),
    ]
    assert presets[0].id == "a"
    assert presets[1].id not in ("a", "")
    assert [p["id"] for p in saved_file(data_dir)] == [p.id for p in presets]
    assert (data_dir / "presets.json.bak").read_text() == original


def test_settings_this_version_doesnt_know_are_dropped(data_dir: Path) -> None:
    original = json.dumps([{"id": "a", "name": "Future", "parameters": {"temperature": 0.4, "mirostat_eta": 0.1}}])
    write_file(data_dir, original)

    presets = loaded(data_dir).list()

    assert [(p.id, p.parameters.model_dump(exclude_none=True)) for p in presets] == [("a", {"temperature": 0.4})]
    assert saved_file(data_dir) == [{"id": "a", "name": "Future", "parameters": {"temperature": 0.4}}]
    assert (data_dir / "presets.json.bak").read_text() == original


def test_a_good_file_is_left_as_it_is(data_dir: Path) -> None:
    original = json.dumps({"presets": [{"id": "a", "name": "Chat", "parameters": {"temperature": 0.7}}]})
    write_file(data_dir, original)

    assert [p.name for p in loaded(data_dir).list()] == ["Chat"]
    assert (data_dir / "presets.json").read_text() == original
    assert not (data_dir / "presets.json.bak").exists()
