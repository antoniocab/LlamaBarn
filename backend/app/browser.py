"""Browser protections for the dashboard and its same-origin API."""

from base64 import b64encode
from secrets import compare_digest

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class BrowserProtection:
    def __init__(self, app: ASGIApp, password: str | None = None) -> None:
        self.app = app
        self.expected = b64encode(f"admin:{password}".encode()) if password is not None else None

    def authorized(self, headers: Headers) -> bool:
        if self.expected is None:
            return True
        values = headers.getlist("authorization")
        if len(values) != 1:
            return False
        scheme, _, token = values[0].partition(" ")
        return scheme.lower() == "basic" and compare_digest(token.lstrip().encode("latin-1"), self.expected)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        api = scope["path"].startswith("/api/")

        async def protected_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Content-Security-Policy"] = "frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
                headers["Referrer-Policy"] = "no-referrer"
                if api:
                    headers.setdefault("Cache-Control", "no-store")
            await send(message)

        # Docker only needs a liveness signal. Keep /api/health and its server metadata private.
        if scope["path"] == "/healthz" and scope["method"] in {"GET", "HEAD"}:
            await Response(status_code=204)(scope, receive, protected_send)
            return

        headers = Headers(scope=scope)
        if not self.authorized(headers):
            response = JSONResponse(
                {"detail": "Authentication required."},
                status_code=401,
                headers={"WWW-Authenticate": 'Basic realm="LlamaBarn", charset="UTF-8"', "Cache-Control": "no-store"},
            )
            await response(scope, receive, protected_send)
            return

        if api and scope["method"] not in {"GET", "HEAD", "OPTIONS"}:
            site = headers.get("sec-fetch-site")
            origin = headers.get("origin")
            # Older browsers may send only Origin. Scripts without browser headers still work.
            if site in {"cross-site", "same-site"} or (
                not site and origin and origin != f"{scope['scheme']}://{headers.get('host')}"
            ):
                response = JSONResponse({"detail": "Cross-origin changes are not allowed."}, status_code=403)
                await response(scope, receive, protected_send)
                return
        await self.app(scope, receive, protected_send)
