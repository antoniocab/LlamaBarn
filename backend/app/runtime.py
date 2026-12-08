"""Start-up chores for the Docker image: own the data folder, then stop being root."""

from __future__ import annotations

import logging
import os
from pathlib import Path

logger = logging.getLogger("llamabarn")

APP_USER = "llamabarn"


def drop_privileges(data_dir: Path, user: str = APP_USER) -> None:
    """When started as root, make DATA_DIR writable and go on as an unprivileged user.

    The image starts as root only for this. A ./data folder that Docker created
    for the bind mount belongs to root: it is handed to the `llamabarn` user. A
    folder that someone created on the host keeps its owner, and LlamaBarn runs
    as that owner, so connections.json stays editable from the host.
    Outside the image (no such user, or not root) nothing changes.
    """
    if os.name != "posix" or os.geteuid() != 0:
        return
    import pwd

    try:
        account = pwd.getpwnam(user)
    except KeyError:
        return
    uid, gid = account.pw_uid, account.pw_gid
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        owner = data_dir.stat()
        if owner.st_uid != 0:
            uid, gid = owner.st_uid, owner.st_gid
        else:
            for path in (data_dir, *data_dir.iterdir()):
                if path.lstat().st_uid == 0:
                    os.chown(path, uid, gid, follow_symlinks=False)
    except OSError as exc:
        logger.warning("Couldn't prepare %s for user %s: %s", data_dir, user, exc)
    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
