"""Run the server with `python -m app` (what the Docker image does)."""

import uvicorn

from .config import Settings
from .runtime import drop_privileges


def main() -> None:
    settings = Settings.from_env()
    drop_privileges(settings.data_dir)
    uvicorn.run("app.main:app", host="0.0.0.0", port=settings.port)


if __name__ == "__main__":
    main()
