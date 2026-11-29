"""Who is calling, and may they.

Three guards, all held in process memory, which is correct for the single
instance this service runs on (a second instance would need a shared store):

- sliding windows per visitor and per network, so one caller cannot crowd out
  the rest;
- a service-wide ceiling on model calls per UTC day, because the model API has
  no hard per-request price;
- a breaker that stops calling the model for a while after its account refuses
  us outright, so visitors are told the demo is offline instead of each
  request failing on its own.
"""

import ipaddress
import math
import time
from collections import defaultdict
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from starlette.requests import Request

from . import config

_PRUNE_EVERY = 256  # admissions between sweeps of callers who went quiet


def _address(text: str) -> str | None:
    """One caller identity from one forwarded entry, or None if it is not an
    address. An IPv6 caller is its /64: a home or a phone holds the whole block,
    so limiting single addresses would limit nothing."""
    text = text.strip()
    if text.startswith("["):  # [v6]:port
        text = text[1:].split("]", 1)[0]
    elif text.count(":") == 1:  # v4:port
        text = text.split(":", 1)[0]
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return None
    if address.version == 6:
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network(f"{address}/64", strict=False))
    return str(address)


def callers(request: Request) -> tuple[str, str, str]:
    """The (visitor, network, peer) this request counts against.

    The service sits behind proxies, so the socket's peer is a proxy and the
    people are in X-Forwarded-For. Traffic from the app arrives through Vercel,
    which overwrites that header with the visitor's address, so the leftmost
    entry is the visitor. Someone calling this host directly can write anything
    on the left, but not on the right: the last entry is appended by the proxy
    nearest us, and the peer is that proxy itself. Limiting all three means a
    forged visitor address buys a caller nothing beyond what their network is
    allowed, whichever of those the host turns out to report honestly.

    The cost is stated plainly: for the app's own traffic the network is
    Vercel, so the network limit is also a ceiling on everyone using the app
    at once. Only a secret shared between Vercel and this host could tell app
    traffic from direct traffic and lift that ceiling."""
    peer = request.client.host if request.client else ""
    fallback = _address(peer) or peer or "unknown"
    forwarded = [
        address
        for entry in ",".join(request.headers.getlist("x-forwarded-for")).split(",")
        if (address := _address(entry))
    ]
    if not forwarded:
        return fallback, fallback, fallback
    return forwarded[0], forwarded[-1], fallback


class Limits:
    def __init__(self, clock: Callable[[], float] = time.time):
        self._clock = clock
        self.reset()

    def reset(self) -> None:
        self._hits: dict[str, list[float]] = defaultdict(list)
        self._spent: dict[str, int] = defaultdict(int)
        self._down_until = 0.0
        self._admissions = 0

    # --- sliding windows ------------------------------------------------------

    def _wait(self, key: str, scale: int, now: float) -> int:
        """Seconds until this key is under both of its windows again."""
        hits = [t for t in self._hits.get(key, ()) if now - t < config.RATE_WINDOW]
        if hits:
            self._hits[key] = hits
        else:
            self._hits.pop(key, None)  # a refused stranger must not cost memory
        wait = 0.0
        if len(hits) >= config.RATE_LIMIT * scale:
            wait = config.RATE_WINDOW - (now - hits[-config.RATE_LIMIT * scale])
        recent = [t for t in hits if now - t < config.BURST_WINDOW]
        if len(recent) >= config.BURST_LIMIT * scale:
            wait = max(wait, config.BURST_WINDOW - (now - recent[-config.BURST_LIMIT * scale]))
        return math.ceil(wait)

    def admit(self, visitor: str, network: str, peer: str | None = None) -> int:
        """0 if the request may go ahead, else the seconds the caller must wait.

        The request is recorded only when admitted, so a caller who keeps
        retrying is not pushed further past the limit by their own retries."""
        now = self._clock()
        keys = {f"visitor {visitor}": 1, f"network {network}": config.NETWORK_FACTOR}
        if peer is not None:
            keys[f"peer {peer}"] = config.NETWORK_FACTOR
        wait = max(self._wait(key, scale, now) for key, scale in keys.items())
        if wait:
            return wait
        for key in keys:
            self._hits[key].append(now)
        self._admissions += 1
        if self._admissions % _PRUNE_EVERY == 0:
            self._forget_quiet_callers(now)
        return 0

    def _forget_quiet_callers(self, now: float) -> None:
        for key in [k for k, hits in self._hits.items() if not hits or now - hits[-1] >= config.RATE_WINDOW]:
            del self._hits[key]

    def tracked(self) -> int:
        return len(self._hits)

    # --- daily budget ---------------------------------------------------------

    def _today(self) -> datetime:
        return datetime.fromtimestamp(self._clock(), timezone.utc)

    def _day(self) -> str:
        day = self._today().strftime("%Y-%m-%d")
        for stale in [d for d in self._spent if d != day]:
            del self._spent[stale]
        return day

    def budget_wait(self) -> int:
        """Seconds until the daily budget reopens if it is spent, else 0."""
        if self._spent[self._day()] < config.DAILY_BUDGET:
            return 0
        now = self._today()
        midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        return math.ceil((midnight - now).total_seconds())

    def spend(self) -> None:
        """One model call, the unit of cost."""
        self._spent[self._day()] += 1

    def refund(self) -> None:
        """Take back a call that turned out to cost nothing."""
        day = self._day()
        self._spent[day] = max(0, self._spent[day] - 1)

    # --- outage breaker -------------------------------------------------------

    def trip(self, seconds: int) -> None:
        self._down_until = self._clock() + seconds

    def down_for(self) -> int:
        """Seconds the breaker stays open, or 0 if the model may be called."""
        return max(0, math.ceil(self._down_until - self._clock()))


limits = Limits()
