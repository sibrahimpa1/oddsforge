"""Desk time: what "now" means for fixtures and prices."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy.orm import Session

from .config import settings
from .db import KV, utcnow


def snapshot_time(s: Session) -> datetime | None:
    kv = s.get(KV, "snapshot")
    return datetime.fromisoformat(kv.value["captured_at"]) if kv else None


def desk_now(s: Session) -> datetime:
    """The real time, or the capture time of the bundled data when the clock is pinned to it."""
    if settings.clock == "snapshot":
        return snapshot_time(s) or utcnow()
    return utcnow()
