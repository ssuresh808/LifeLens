"""The one place that talks to the model.

A call either returns an Answer or raises an UpstreamError that already says
what the visitor should be told and whether the failure cost anything. Nothing
outside this module needs to know which SDK, which error class, or which stop
reason was involved."""

import asyncio
import logging
import re
import time
from functools import cache
from collections.abc import Iterable
from dataclasses import dataclass
from urllib.parse import urlsplit

import anthropic
import httpx2
from pydantic import BaseModel, ValidationError

from . import config

logger = logging.getLogger("lifelens.llm")

WEB_SEARCH_TOOL = "web_search_20260209"

# The newest models run safety classifiers that can decline a harmless request.
# Opting in lets the API retry such a request on a sibling model inside the same
# call, so a false positive is not a failed answer.
FALLBACK_BETA = "server-side-fallback-2026-07-01"
FALLBACK_MODELS = frozenset({"claude-opus-5-5", "claude-sonnet-5-5"})

MAX_RESUMES = 2  # times a paused web-search turn is picked up again
MAX_SOURCES = 5

TOO_SLOW = "That took too long, so Berry stopped. Please try again."
UNREACHABLE = "Couldn't reach the AI model. Please try again."
BUSY = "The AI model is busy right now. Give it a moment, then try again."
OFFLINE = "The demo's AI service is unavailable right now. Please check back later."
REJECTED = "The AI model couldn't work with that request. Try a different photo or wording."
CUT_OFF = "The answer ran too long and was cut off. Ask for a shorter version."
UNREADABLE = "The answer came back garbled. Please try again."


class UpstreamError(Exception):
    """The model call failed. `detail` is written for the visitor."""

    def __init__(
        self, status: int, detail: str, *,
        retry_after: int | None = None, charged: bool = True, outage: bool = False,
    ):
        super().__init__(detail)
        self.status = status
        self.detail = detail
        self.retry_after = retry_after
        self.charged = charged  # False when the failed call certainly cost nothing
        self.outage = outage  # True when every call will fail until someone fixes the account


@dataclass(frozen=True)
class Answer:
    output: BaseModel | None  # None when the model declined to answer
    searched: tuple[str, ...] = ()  # pages the search tool actually returned


_client: anthropic.AsyncAnthropic | None = None
_fallbacks_ok = True


def _get_client() -> anthropic.AsyncAnthropic:
    """One client for the life of the process, so connections are reused."""
    global _client
    if _client is None:
        _client = anthropic.AsyncAnthropic(
            api_key=config.api_key(),
            # A streamed call sends something every few seconds; this is the
            # longest silence tolerated, not a cap on the whole answer.
            timeout=anthropic.Timeout(config.UPSTREAM_QUIET, connect=10.0),
            max_retries=2,  # the SDK backs off and retries 429, 5xx and dropped connections
        )
    return _client


async def close() -> None:
    global _client
    if _client is not None:
        await _client.close()
        _client = None


async def ask(
    *, model: str, effort: str, max_tokens: int, system: str, messages: list[dict],
    output: type[BaseModel], web_search: bool = False, cache: bool = False,
) -> Answer:
    """One question to the model, answered in the shape of `output`."""
    request: dict = {
        "model": model,
        "max_tokens": max_tokens,
        "system": system,
        "messages": messages,
        # The answer is held to this schema as it is written, so it always parses.
        "output_config": {"effort": effort, "format": {"type": "json_schema", "schema": _schema(output)}},
    }
    if web_search:
        request["tools"] = [
            {"type": WEB_SEARCH_TOOL, "name": "web_search", "max_uses": config.WEB_SEARCH_MAX_USES}
        ]
    if cache:
        request["cache_control"] = {"type": "ephemeral"}

    started = time.monotonic()
    try:
        async with asyncio.timeout(config.UPSTREAM_DEADLINE):
            turns = await _converse(request)
    except TimeoutError:
        logger.error("model call passed its %ss deadline | model=%s", config.UPSTREAM_DEADLINE, model)
        raise UpstreamError(504, TOO_SLOW) from None
    except anthropic.APITimeoutError:
        logger.error("model went quiet for %ss | model=%s", config.UPSTREAM_QUIET, model)
        raise UpstreamError(504, TOO_SLOW) from None
    except anthropic.APIConnectionError as exc:
        logger.error("could not reach the model | %r", exc)
        raise UpstreamError(502, UNREACHABLE, charged=False) from None
    except anthropic.APIStatusError as exc:
        raise _from_status(exc) from None
    # Once an answer has started streaming, a stall or a dropped connection
    # arrives as the HTTP library's own error, not the SDK's.
    except httpx2.TimeoutException:
        logger.error("model went quiet mid-answer | model=%s", model)
        raise UpstreamError(504, TOO_SLOW) from None
    except httpx2.HTTPError as exc:
        logger.error("lost the model mid-answer | %r", exc)
        raise UpstreamError(502, UNREACHABLE) from None

    last = turns[-1]
    _log_usage(turns, time.monotonic() - started)
    searched = tuple(url for turn in turns for url in _searched(turn))
    if last.stop_reason == "refusal":
        return Answer(None, searched)
    if last.stop_reason == "max_tokens":
        raise UpstreamError(502, CUT_OFF)
    if last.stop_reason == "pause_turn":
        raise UpstreamError(504, TOO_SLOW)
    return Answer(_output(last, output), searched)


async def _converse(request: dict) -> list:
    """Send the request, picking a paused turn back up until it finishes.

    A turn that uses web search runs a loop on the model's side and can stop
    partway with `pause_turn`. Sending its content back resumes it."""
    turns = [await _send(request)]
    said: list = []
    while turns[-1].stop_reason == "pause_turn" and len(turns) <= MAX_RESUMES:
        said.extend(turns[-1].content)
        resumed = {**request, "messages": [*request["messages"], {"role": "assistant", "content": list(said)}]}
        turns.append(await _send(resumed))
    return turns


async def _send(request: dict):
    global _fallbacks_ok
    client = _get_client()
    if _fallbacks_ok and request["model"] in FALLBACK_MODELS:
        try:
            return await _stream(client.beta.messages, {**request, "betas": [FALLBACK_BETA], "fallbacks": "default"})
        except anthropic.BadRequestError as exc:
            if "fallback" not in str(exc.message).lower():
                raise
            # The opt-in is a beta. If it stops being accepted, answers matter more.
            _fallbacks_ok = False
            logger.warning("fallback opt-in refused, continuing without it | %s", str(exc.message)[:200])
    return await _stream(client.messages, request)


async def _stream(api, request: dict):
    """Streamed so a long answer is never mistaken for a dead connection."""
    async with api.stream(**request) as stream:
        return await stream.get_final_message()


@cache
def _schema(output: type[BaseModel]) -> dict:
    return anthropic.transform_schema(output)


def _output(message, output: type[BaseModel]) -> BaseModel:
    """The reply as the model it was asked for. The answer is the last text the
    model wrote; anything before it belongs to a search."""
    texts = [block.text for block in message.content if block.type == "text"]
    try:
        return output.model_validate_json(texts[-1] if texts else "")
    except ValidationError as exc:
        logger.error("model reply did not fit %s | %s | raw: %s", output.__name__, str(exc)[:200], "".join(texts)[:300])
        raise UpstreamError(502, UNREADABLE) from None


def _searched(message) -> Iterable[str]:
    for block in message.content:
        if block.type != "web_search_tool_result":
            continue
        results = block.content if isinstance(block.content, list) else []  # an error is a single object
        for result in results:
            url = getattr(result, "url", None)
            if url:
                yield url


def _site(url: str) -> str:
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https"):
        return ""
    return (parts.hostname or "").lower().removeprefix("www.")


def searched_only(sources: list, searched: Iterable[str]) -> list:
    """The sources that a search really returned.

    A model can write a convincing link to a page that does not exist. A source
    is kept only if the search tool returned a page on the same site, so every
    link shown to a visitor leads somewhere the answer could have come from."""
    sites = {_site(url) for url in searched} - {""}
    kept, seen = [], set()
    for source in sources:
        if _site(source.url) in sites and source.url not in seen:
            seen.add(source.url)
            kept.append(source)
    return kept[:MAX_SOURCES]


_ACCOUNT_ERRORS = (
    anthropic.AuthenticationError,
    anthropic.PermissionDeniedError,
    anthropic.PaymentRequiredError,
    anthropic.NotFoundError,  # the configured model does not exist
    anthropic.EnforcedSpendLimitReachedError,
    anthropic.ContractSpendLimitReachedError,
    anthropic.OrganizationOnHoldError,
)
_PASSING_TROUBLE = frozenset({"overloaded_error", "api_error", "rate_limit_error", "timeout_error"})
# An exhausted balance arrives as a plain 400 with no class of its own.
_OUT_OF_CREDIT = re.compile(r"credit balance|spend limit|billing", re.IGNORECASE)


def _from_status(exc: anthropic.APIStatusError) -> UpstreamError:
    message = str(getattr(exc, "message", exc))
    logger.error(
        "model refused the call | status=%s type=%s request=%s | %s",
        exc.status_code, getattr(exc, "type", None), getattr(exc, "request_id", None), message[:300],
    )
    if exc.status_code < 400:
        # An error event inside a stream that had already answered 200. The
        # status says nothing; the kind of error is in the body. It may be billed.
        body = exc.body if isinstance(exc.body, dict) else {}
        kind = (body.get("error") or {}).get("type", "") if isinstance(body.get("error"), dict) else ""
        if kind in _PASSING_TROUBLE:
            return UpstreamError(503, BUSY, retry_after=10)
        return UpstreamError(502, REJECTED)
    if isinstance(exc, _ACCOUNT_ERRORS) or (exc.status_code == 400 and _OUT_OF_CREDIT.search(message)):
        return UpstreamError(503, OFFLINE, charged=False, outage=True)
    if isinstance(exc, anthropic.RateLimitError) or exc.status_code >= 500:
        return UpstreamError(503, BUSY, retry_after=_retry_after(exc), charged=False)
    return UpstreamError(502, REJECTED, charged=False)


def _retry_after(exc: anthropic.APIStatusError) -> int:
    try:
        seconds = int(float(exc.response.headers.get("retry-after", "")))
    except (TypeError, ValueError):
        seconds = 10
    return max(1, min(seconds, 120))


def _log_usage(turns: list, seconds: float) -> None:
    """One line per call: what it cost and how long it took."""
    def total(name: str) -> int:
        return sum(getattr(turn.usage, name, 0) or 0 for turn in turns)

    last = turns[-1]
    searches = sum(getattr(getattr(turn.usage, "server_tool_use", None), "web_search_requests", 0) or 0 for turn in turns)
    logger.info(
        "model call | model=%s stop=%s in=%s out=%s cache_read=%s cache_write=%s searches=%s turns=%s seconds=%.1f message=%s",
        getattr(last, "model", "?"), last.stop_reason, total("input_tokens"), total("output_tokens"),
        total("cache_read_input_tokens"), total("cache_creation_input_tokens"), searches, len(turns),
        seconds, getattr(last, "id", None),
    )
