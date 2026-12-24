"""Request guards: body size, rate limits, response headers, admin access."""

from __future__ import annotations

import hmac
import threading
import time
from collections import OrderedDict

from fastapi import Header, HTTPException, Request

from .config import settings

MAX_BODY = 64 * 1024
HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"cross-origin-resource-policy", b"cross-origin"),
]


class GuardMiddleware:
    """Refuses bodies over MAX_BODY (declared or streamed) and adds security headers."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with_headers(msg):
            if msg["type"] == "http.response.start":
                msg = {**msg, "headers": [*msg.get("headers", []), *HEADERS]}
                if scope["path"] not in ("/docs", "/redoc"):
                    msg["headers"].append(
                        (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'")
                    )
            await send(msg)

        async def refuse():
            body = b'{"detail":"request body too large"}'
            await send_with_headers(
                {
                    "type": "http.response.start",
                    "status": 413,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"content-length", str(len(body)).encode()),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})

        declared = dict(scope["headers"]).get(b"content-length", b"0")
        if not declared.isdigit() or int(declared) > MAX_BODY:
            return await refuse()
        # Read the body here: raising from inside `receive` would be turned into a 400 by the framework.
        chunks, size, more = [], 0, scope["method"] not in ("GET", "HEAD", "OPTIONS")
        while more:
            msg = await receive()
            if msg["type"] == "http.disconnect":
                return None
            size += len(msg.get("body", b""))
            if size > MAX_BODY:
                return await refuse()
            chunks.append(msg.get("body", b""))
            more = msg.get("more_body", False)
        sent = False

        async def replay():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": b"".join(chunks), "more_body": False}
            return await receive()

        await self.app(scope, replay, send_with_headers)


class RateLimiter:
    """Token buckets in memory. One process, bounded size: the oldest client is dropped first."""

    def __init__(self, max_keys: int = 10_000):
        self._b: OrderedDict[tuple, tuple[float, float]] = OrderedDict()
        self._lock = threading.Lock()
        self.max_keys = max_keys

    def take(self, key: tuple, burst: int, per_seconds: float, now: float | None = None) -> float:
        """Returns 0 when allowed, otherwise the seconds to wait."""
        now = time.monotonic() if now is None else now
        rate = burst / per_seconds
        with self._lock:
            tokens, at = self._b.pop(key, (float(burst), now))
            tokens = min(float(burst), tokens + (now - at) * rate)
            wait = 0.0 if tokens >= 1 else (1 - tokens) / rate
            self._b[key] = (tokens - 1 if wait == 0 else tokens, now)
            while len(self._b) > self.max_keys:
                self._b.popitem(last=False)
        return wait

    def reset(self) -> None:
        with self._lock:
            self._b.clear()


limiter = RateLimiter()


def limit(name: str, burst: int, per_seconds: float):
    """Dependency: at most `burst` calls per window for each client address."""

    def dep(request: Request) -> None:
        host = request.client.host if request.client else "?"
        wait = limiter.take((name, host), burst, per_seconds)
        if wait:
            raise HTTPException(
                429, "Too many requests. Try again shortly.", headers={"Retry-After": str(int(wait) + 1)}
            )

    return dep


def require_admin(x_admin_token: str | None = Header(default=None)) -> None:
    """Off unless ODDSFORGE_ADMIN_TOKEN is set; compared in constant time."""
    if not settings.admin_token:
        raise HTTPException(404)
    if not hmac.compare_digest((x_admin_token or "").encode(), settings.admin_token.encode()):
        raise HTTPException(403, "admin token required")
