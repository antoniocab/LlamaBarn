"""Start-up in the Docker image: who owns DATA_DIR, and dropping root."""

from __future__ import annotations

import os
import pwd
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.runtime import drop_privileges

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX only")

APP_UID = APP_GID = 10001


class Calls:
    """What drop_privileges did, instead of doing it."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, euid: int = 0, user_exists: bool = True) -> None:
        self.chowned: list[tuple[str, int, int]] = []
        self.groups: list[list[int]] = []
        self.gid: int | None = None
        self.uid: int | None = None

        def getpwnam(name: str) -> Any:
            if not user_exists or name != "llamabarn":
                raise KeyError(name)
            return SimpleNamespace(pw_uid=APP_UID, pw_gid=APP_GID)

        def chown(path: Any, uid: int, gid: int, *, follow_symlinks: bool = True) -> None:
            assert follow_symlinks is False
            self.chowned.append((os.fspath(path), uid, gid))

        monkeypatch.setattr(os, "geteuid", lambda: euid)
        monkeypatch.setattr(pwd, "getpwnam", getpwnam)
        monkeypatch.setattr(os, "chown", chown)
        monkeypatch.setattr(os, "setgroups", self.groups.append)
        monkeypatch.setattr(os, "setgid", lambda gid: setattr(self, "gid", gid))
        monkeypatch.setattr(os, "setuid", lambda uid: setattr(self, "uid", uid))


def owned_by_root(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make every file look like root's, as in a folder Docker created for a bind mount."""
    real_stat = Path.stat

    def as_root(self: Path, *, follow_symlinks: bool = True) -> os.stat_result:
        values = list(real_stat(self, follow_symlinks=follow_symlinks)[:10])
        values[4] = values[5] = 0  # st_uid, st_gid
        return os.stat_result(values)

    monkeypatch.setattr(Path, "stat", as_root)
    monkeypatch.setattr(Path, "lstat", lambda self: as_root(self, follow_symlinks=False))


def test_nothing_happens_when_not_root(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = Calls(monkeypatch, euid=1000)

    drop_privileges(tmp_path / "data")

    assert (calls.uid, calls.gid, calls.chowned) == (None, None, [])
    assert not (tmp_path / "data").exists()


def test_nothing_happens_without_the_app_user(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = Calls(monkeypatch, user_exists=False)

    drop_privileges(tmp_path / "data")

    assert (calls.uid, calls.gid, calls.chowned) == (None, None, [])


def test_a_root_owned_folder_is_given_to_the_app_user(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    (data / "connections.json").write_text('{"connections": []}')
    calls = Calls(monkeypatch)
    owned_by_root(monkeypatch)

    drop_privileges(data)

    assert sorted(calls.chowned) == [
        (str(data), APP_UID, APP_GID),
        (str(data / "connections.json"), APP_UID, APP_GID),
    ]
    assert calls.groups == [[]]
    assert (calls.gid, calls.uid) == (APP_GID, APP_UID)


def test_a_missing_folder_is_created(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = Calls(monkeypatch)
    owned_by_root(monkeypatch)

    drop_privileges(tmp_path / "data")

    assert (tmp_path / "data").is_dir()
    assert calls.chowned == [(str(tmp_path / "data"), APP_UID, APP_GID)]
    assert calls.uid == APP_UID


def test_a_folder_from_the_host_keeps_its_owner(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Created by someone on the host: LlamaBarn runs as that person, so the file stays theirs.
    data = tmp_path / "data"
    data.mkdir()
    owner = data.stat()
    calls = Calls(monkeypatch)

    drop_privileges(data)

    assert calls.chowned == []
    assert (calls.gid, calls.uid) == (owner.st_gid, owner.st_uid)


def test_root_is_dropped_even_if_the_folder_cannot_be_prepared(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    blocker = tmp_path / "file"
    blocker.write_text("not a folder")
    calls = Calls(monkeypatch)

    drop_privileges(blocker / "data")

    assert (calls.gid, calls.uid) == (APP_GID, APP_UID)
