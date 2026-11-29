"""Every setting the service reads from its environment, in one place.

Other modules read these as `config.NAME` at call time, so a test can swap one
value without reloading anything."""

import os


def _int(name: str, default: int) -> int:
    return int(os.getenv(name, str(default)))


# Models. Scans want speed; chat wants the stronger reasoner. Both think only as
# much as the effort level allows, and "low" is what keeps answers quick.
MODEL = os.getenv("LIFELENS_MODEL", "claude-sonnet-5-5")
CHAT_MODEL = os.getenv("LIFELENS_CHAT_MODEL", "claude-opus-5-5")
EFFORT = os.getenv("LIFELENS_EFFORT", "low")
CHAT_EFFORT = os.getenv("LIFELENS_CHAT_EFFORT", "low")

# Room for the model's thinking plus its reply. Hitting this cuts an answer off.
MAX_TOKENS = _int("LIFELENS_MAX_TOKENS", 8000)
CHAT_MAX_TOKENS = _int("LIFELENS_CHAT_MAX_TOKENS", 12000)

# The proxy in front gives up at 120 seconds, so the service answers first.
UPSTREAM_DEADLINE = _int("LIFELENS_UPSTREAM_DEADLINE", 100)  # whole call, retries included
UPSTREAM_QUIET = _int("LIFELENS_UPSTREAM_QUIET", 60)  # longest silence inside one attempt
WEB_SEARCH_MAX_USES = _int("LIFELENS_WEB_SEARCH_MAX_USES", 2)

# Per-visitor limits. The burst window stops rapid fire; the long one caps use.
RATE_LIMIT = _int("LIFELENS_RATE_LIMIT", 20)
RATE_WINDOW = _int("LIFELENS_RATE_WINDOW", 60 * 60)
BURST_LIMIT = _int("LIFELENS_BURST_LIMIT", 5)
BURST_WINDOW = _int("LIFELENS_BURST_WINDOW", 60)
# Whoever the nearest proxy says is connecting gets this many visitors' worth
# before being slowed as a whole. For the app's own traffic that is Vercel, so
# this is also the ceiling on everyone using the app at once: keep it generous.
NETWORK_FACTOR = _int("LIFELENS_NETWORK_FACTOR", 20)

# Service-wide ceiling on model calls per UTC day, whoever makes them.
DAILY_BUDGET = _int("LIFELENS_DAILY_BUDGET", 1000)

# After the model account itself refuses us (bad key, no credit), stop asking
# for this long and tell visitors the demo is offline.
OUTAGE_COOLDOWN = _int("LIFELENS_OUTAGE_COOLDOWN", 600)

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # decoded
# Two images as base64 plus thirty turns of text, with headroom.
MAX_BODY_BYTES = _int("LIFELENS_MAX_BODY_BYTES", 15 * 1024 * 1024)

CORS_ORIGINS = os.getenv("LIFELENS_CORS_ORIGINS", "http://localhost:5173")
# Which build is running. Render sets this on every deploy.
COMMIT = os.getenv("RENDER_GIT_COMMIT", "")[:7]


def api_key() -> str | None:
    return os.getenv("ANTHROPIC_API_KEY")


def is_paused() -> bool:
    """The owner's kill switch, read per request so it flips without a deploy."""
    return os.getenv("LIFELENS_PAUSED", "").strip().lower() in {"1", "true", "yes", "on"}
