"""HybridCache: shared Toolforge Redis with a cachetools.TTLCache fallback."""
import hashlib
import hmac
import json
import logging
import threading
import time

from cachetools import TTLCache

_MAX_TTL = 8 * 86400
log = logging.getLogger(__name__)


class HybridCache:
    RETRY_AFTER = 60  # seconds before trying a dead Redis again

    def __init__(self, redis_url=None, prefix="cve_", max_bytes=16 * 1024 * 1024, secret=""):
        if redis_url and not secret:
            log.warning("CACHE_SECRET is not set: Redis disabled, using memory cache.")
            redis_url = None
        self._secret = (secret or "").encode()
        self.prefix = prefix
        # Bounded by the size of what is stored, not by the number of entries, so that
        # large junk entries cannot grow memory without limit.
        self._max_entry = max_bytes // 8
        self._mem = TTLCache(maxsize=max_bytes, ttl=_MAX_TTL, getsizeof=lambda entry: entry[2])
        self._lock = threading.Lock()
        self._redis_url = redis_url
        self._redis = None
        self._down_until = 0.0
        self.backend = "memory"

    # -- redis plumbing ---------------------------------------------------
    def _client(self):
        if not self._redis_url or time.time() < self._down_until:
            return None
        if self._redis is None:
            try:
                import redis

                self._redis = redis.Redis.from_url(
                    self._redis_url, socket_connect_timeout=1.5, socket_timeout=1.5
                )
                self._redis.ping()
                self.backend = "redis"
            except Exception as exc:
                log.warning("Redis unavailable (%s): using the memory cache.", type(exc).__name__)
                self._mark_down()
                return None
        return self._redis

    def _mark_down(self):
        self._redis = None
        self.backend = "memory"
        self._down_until = time.time() + self.RETRY_AFTER

    # -- signing ------------------------------------------------------------
    def _sign(self, key, payload):
        return hmac.new(self._secret, key.encode() + b"\0" + payload, hashlib.sha256).hexdigest().encode()

    def _pack(self, key, value, ttl):
        # The expiry is inside the signature, so an old value written back later is refused.
        payload = json.dumps({"e": time.time() + ttl, "v": value}).encode()
        return self._sign(key, payload) + b"." + payload

    def _unpack(self, key, raw):
        """Return the value only if we signed it for this key and it has not expired."""
        sig, _, payload = raw.partition(b".")
        if not hmac.compare_digest(sig, self._sign(key, payload)):
            return None
        entry = json.loads(payload)
        if not isinstance(entry, dict) or entry.get("e", 0) <= time.time():
            return None
        return entry.get("v")

    # -- api --------------------------------------------------------------
    def get(self, key):
        full = self.prefix + key
        client = self._client()
        if client is not None:
            try:
                raw = client.get(full)
                if raw is not None:
                    value = self._unpack(full, raw)
                    if value is not None:
                        return value
            except Exception:
                self._mark_down()
        with self._lock:
            entry = self._mem.get(full)
        if entry and entry[0] > time.time():
            return entry[1]
        return None

    def set(self, key, value, ttl):
        full = self.prefix + key
        client = self._client()
        if client is not None:
            try:
                client.setex(full, ttl, self._pack(full, value, ttl))
            except Exception:
                self._mark_down()
        size = len(full) + len(json.dumps(value))
        with self._lock:
            if size <= self._max_entry:
                self._mem[full] = (time.time() + ttl, value, size)
            else:
                self._mem.pop(full, None)

    def get_or_set(self, key, ttl, factory):
        hit = self.get(key)
        if hit is not None:
            return hit
        value = factory()
        if value is not None:
            self.set(key, value, ttl)
        return value
