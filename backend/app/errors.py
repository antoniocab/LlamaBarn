"""Error answers of LlamaBarn's own, with a code the web UI can translate."""

from __future__ import annotations

from typing import Any


class FieldError(ValueError):
    """What is wrong with one field: a message for people, and a code with its values for translations."""

    def __init__(self, code: str, message: str, **params: Any) -> None:
        super().__init__(message)
        self.code = code
        self.params = params

    def as_dict(self) -> dict[str, Any]:
        return {"code": self.code, "params": self.params}


class InvalidFields(Exception):
    """Some fields of a request are wrong. `errors` maps each to a message, `codes` to its code and values."""

    def __init__(self, problems: dict[str, FieldError]) -> None:
        super().__init__(" ".join(str(problem) for problem in problems.values()))
        self.problems = problems

    @property
    def errors(self) -> dict[str, str]:
        return {field: str(problem) for field, problem in self.problems.items()}

    @property
    def codes(self) -> dict[str, dict[str, Any]]:
        return {field: problem.as_dict() for field, problem in self.problems.items()}


class AppError(Exception):
    """An error answer of LlamaBarn's own: a message, and a code with its values for translations."""

    def __init__(self, status_code: int, code: str, message: str, **params: Any) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.params = params


def error_body(message: str, code: str | None = None, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """`detail` in English, and with a code the web UI can show it in the reader's language."""
    body: dict[str, Any] = {"detail": message}
    if code:
        body["code"] = code
        body["params"] = params or {}
    return body
