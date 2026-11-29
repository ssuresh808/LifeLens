"""LifeLens API: the proxy between the app and the model.

Keeps the model key off the client, checks every request before it can cost
anything, and returns only answers that match the ScanResult or ChatReply
contract. Who may call is in limits.py, the model call in llm.py, the wording
Berry is given in prompts.py, and every setting in config.py."""

import base64
import binascii
import logging
import math
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import config, llm
from .limits import callers, limits
from .models import ChatReply, ChatRequest, ScanRequest, ScanResult
from .prompts import build_chat_prompt, build_scan_prompt, scan_request_text

logger = logging.getLogger("lifelens")
logging.basicConfig(level=logging.INFO)
logging.getLogger("httpx2").setLevel(logging.WARNING)  # one line per model call is ours, in llm.py

MAX_IMAGE_BASE64 = math.ceil(config.MAX_IMAGE_BYTES / 3) * 4

PAUSED = "LifeLens is paused for maintenance. Please check back soon."
AT_CAPACITY = "LifeLens has reached its daily capacity. Please try again tomorrow."
TOO_LARGE = "That request is too large for LifeLens."
BROKEN = "Something went wrong on our side. Please try again."
DECLINED_SCAN = "Berry can't help with that photo. Try a different one."
DECLINED_CHAT = "I can't help with that one. Is there something else I can do for you?"

# Sent on every response, errors included. The API only ever returns JSON, so
# its own policy forbids rendering anything; the app sets its own headers.
SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    # Answers are personal and health changes by the second: no proxy keeps either.
    "Cache-Control": "no-store",
}


def _cors_origins(raw: str) -> list[str]:
    """The exact origins a browser may call the API from. A wildcard is never
    honoured: the app reaches the API through same-origin rewrites, so nothing
    legitimate needs one."""
    origins = [origin.strip() for origin in raw.split(",")]
    if "*" in origins:
        logger.warning("Ignoring '*' in LIFELENS_CORS_ORIGINS; list exact origins instead.")
    return [origin for origin in origins if origin and origin != "*"]


class BodyLimit:
    """Refuses a request body bigger than the service could use, before it is
    held in memory. The host is reachable directly, so no proxy does this.

    A body that declares its size is refused unread. One that does not (a
    chunked upload) is counted as it arrives; past the limit the app is told
    the client hung up, whatever it then tries to say is dropped, and the
    caller gets the 413."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        refuse = JSONResponse({"detail": TOO_LARGE}, status_code=413, headers=SECURITY_HEADERS)
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > config.MAX_BODY_BYTES:
            return await refuse(scope, receive, send)
        seen, over = 0, False

        async def counted() -> Message:
            nonlocal seen, over
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > config.MAX_BODY_BYTES:
                    over = True
                    return {"type": "http.disconnect"}
            return message

        async def unless_over(message: Message) -> None:
            if not over:
                await send(message)

        await self.app(scope, counted, unless_over)
        if over:
            await refuse(scope, receive, send)


@asynccontextmanager
async def _lifespan(_: FastAPI):
    yield
    await llm.close()


app = FastAPI(title="LifeLens API", version="2.0.0", lifespan=_lifespan, docs_url=None, redoc_url=None)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(config.CORS_ORIGINS),
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type"],  # the only header the client sends
)


@app.middleware("http")
async def _envelope(request: Request, call_next):
    """Every response leaves with the security headers and an id that also
    appears in the logs, including the response to a bug."""
    started = time.monotonic()
    request_id = uuid.uuid4().hex[:12]
    try:
        response = await call_next(request)
    except Exception:  # noqa: BLE001 - the last line of defence
        logger.exception("unhandled error | request=%s", request_id)
        response = JSONResponse({"detail": BROKEN}, status_code=500)
    for key, value in SECURITY_HEADERS.items():
        response.headers.setdefault(key, value)
    response.headers["X-Request-ID"] = request_id
    if request.url.path != "/health":
        logger.info(
            "%s %s -> %s in %.1fs | request=%s",
            request.method, request.url.path, response.status_code, time.monotonic() - started, request_id,
        )
    return response


app.add_middleware(BodyLimit)  # added last, so it runs first


def _closed() -> tuple[str, str, int] | None:
    """Why the service is not answering right now, if it is not: the reason, the
    words for the visitor, and the seconds until it is worth asking again (0 if
    nobody knows)."""
    if config.is_paused():
        return "maintenance", PAUSED, 0
    if wait := limits.down_for():
        return "unavailable", llm.OFFLINE, wait
    if wait := limits.budget_wait():
        return "capacity", AT_CAPACITY, wait
    return None


def _a_while(seconds: int) -> str:
    if seconds < 90:
        return f"{seconds} seconds"
    return f"{math.ceil(seconds / 60)} minutes"


def _gate(request: Request) -> None:
    """Turn the request away if the service is closed (503) or this caller is
    asking too fast (429). Runs before anything that costs money."""
    if closed := _closed():
        _, detail, wait = closed
        raise HTTPException(503, detail, headers={"Retry-After": str(wait)} if wait else None)
    if wait := limits.admit(*callers(request)):
        raise HTTPException(
            429,
            f"That's a lot of requests in a short time. Try again in {_a_while(wait)}.",
            headers={"Retry-After": str(wait)},
        )


def _image_block(data: str, media_type: str) -> dict:
    if len(data) > MAX_IMAGE_BASE64:
        raise HTTPException(413, "Image exceeds the 5 MB limit.")
    try:
        base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, "image_base64 is not valid base64.") from None
    return {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}}


async def _ask(**call) -> llm.Answer:
    """One paid model call, counted against the daily budget."""
    if not config.api_key():
        raise HTTPException(500, "Server is missing ANTHROPIC_API_KEY.")
    limits.spend()
    try:
        return await llm.ask(**call)
    except llm.UpstreamError as exc:
        if not exc.charged:
            limits.refund()
        if exc.outage:
            limits.trip(config.OUTAGE_COOLDOWN)
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        raise HTTPException(exc.status, exc.detail, headers=headers) from None


@app.get("/health")
def health() -> dict:
    """Cheap, never calls the model. `paused` is true whenever the service
    would turn a request away for everyone, and `reason` says why."""
    closed = _closed()
    return {
        "status": "ok",
        "paused": closed is not None,
        "reason": closed[0] if closed else None,
        "model": config.MODEL,
        "chat_model": config.CHAT_MODEL,
        "commit": config.COMMIT,
    }


@app.post("/scan", response_model=ScanResult)
async def scan(req: ScanRequest, request: Request) -> ScanResult:
    _gate(request)
    photo = _image_block(req.image_base64, req.media_type)
    answer = await _ask(
        model=config.MODEL,
        effort=config.EFFORT,
        max_tokens=config.MAX_TOKENS,
        system=build_scan_prompt(req.mode, req.web_search, locale=req.locale, time_zone=req.time_zone),
        messages=[{"role": "user", "content": [photo, {"type": "text", "text": scan_request_text(req.note)}]}],
        output=ScanResult,
        web_search=req.web_search,
    )
    if answer.output is None:
        raise HTTPException(422, DECLINED_SCAN)
    result: ScanResult = answer.output
    result.sources = llm.searched_only(result.sources, answer.searched)
    if result.unclear and result.confidence == "high":
        # Whatever the model felt, an answer resting on something it could not
        # read is not a sure one.
        result.confidence = "medium"
    return result


def _conversation(req: ChatRequest) -> list[dict]:
    messages: list[dict] = []
    for m in req.messages:
        content: list[dict] = []
        if m.image_base64:
            content.append(_image_block(m.image_base64, m.media_type))
        if text := m.text.strip():
            content.append({"type": "text", "text": text})
        if not content:
            if m.role == "user":
                raise HTTPException(400, "A message needs text or an image.")
            content.append({"type": "text", "text": "..."})  # keeps the turns alternating
        # After a failed turn the app resends two user messages in a row, and
        # the model API wants the roles to alternate, so they become one turn.
        if messages and messages[-1]["role"] == m.role:
            messages[-1]["content"].extend(content)
        else:
            messages.append({"role": m.role, "content": content})
    return messages


@app.post("/chat", response_model=ChatReply)
async def chat(req: ChatRequest, request: Request) -> ChatReply:
    _gate(request)
    answer = await _ask(
        model=config.CHAT_MODEL,
        effort=config.CHAT_EFFORT,
        max_tokens=config.CHAT_MAX_TOKENS,
        system=build_chat_prompt(req.tab, req.web_search, locale=req.locale, time_zone=req.time_zone),
        messages=_conversation(req),
        output=ChatReply,
        web_search=req.web_search,
        cache=True,  # each turn resends the conversation so far; the repeat is read from cache
    )
    if answer.output is None:
        return ChatReply(
            message=DECLINED_CHAT, steps=[], caution="", goal="", dishes=[], recipe=None, chips=[], sources=[]
        )
    reply: ChatReply = answer.output
    reply.sources = llm.searched_only(reply.sources, answer.searched)
    return reply
