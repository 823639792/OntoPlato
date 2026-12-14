"""Per-process cache for the platform token handed to one conversation.

The governance backend runs the AI turn itself, so a short-lived token captured from the
stream request is enough for a tool to read the platform ontology. Nothing is written to
the database; a restart simply asks the reader to send another message.
"""

from __future__ import annotations

import base64
import json
import threading
import time
from typing import ClassVar

# The platform token is a short-lived JWT; keep a conservative ceiling for opaque values.
_DEFAULT_TTL_SECONDS = 2 * 60 * 60


def _token_ttl(token: str) -> int:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload).decode("utf-8"))
        expires_at = int(claims.get("exp") or 0)
        if expires_at:
            return max(60, expires_at - int(time.time()))
    except (IndexError, ValueError, TypeError):
        pass
    return _DEFAULT_TTL_SECONDS


class PlatformTokenCache:
    """Conversation keyed token store with expiry; bounded so a long-lived process stays small."""

    _MAX_ENTRIES: ClassVar[int] = 2000

    def __init__(self) -> None:
        self._items: dict[str, tuple[str, float]] = {}
        self._lock = threading.Lock()

    def put(self, conversation_id: str, token: str) -> None:
        key = str(conversation_id or "").strip()
        value = str(token or "").strip()
        if not key or not value:
            return
        with self._lock:
            if len(self._items) >= self._MAX_ENTRIES:
                now = time.time()
                self._items = {k: v for k, v in self._items.items() if v[1] > now}
            self._items[key] = (value, time.time() + _token_ttl(value))

    def get(self, conversation_id: str) -> str:
        key = str(conversation_id or "").strip()
        with self._lock:
            entry = self._items.get(key)
            if not entry:
                return ""
            token, expires_at = entry
            if expires_at <= time.time():
                self._items.pop(key, None)
                return ""
            return token

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


platform_token_cache = PlatformTokenCache()
