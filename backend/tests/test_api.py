"""The endpoints: what they check before a call can cost anything, what they
hand the model, and what they do with its answer. The model call itself is
replaced by a fake; test_llm.py covers the real one."""

import asyncio
import base64

import pytest
from fastapi.testclient import TestClient

from app import config, llm, main
from app.limits import limits
from app.main import app
from app.models import ChatReply, ScanResult, Source

client = TestClient(app, raise_server_exceptions=False)
FAKE_IMG = base64.b64encode(b"x" * 200).decode()
SCAN = {"mode": "auto", "media_type": "image/jpeg", "image_base64": FAKE_IMG}
CHAT = {"messages": [{"role": "user", "text": "hi"}]}
PREFLIGHT = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"}


def a_scan(**over) -> ScanResult:
    fields = dict(observed=["E24"], unclear=[], category="Dishwasher error", title="Bosch E24 drain fault",
                  confidence="high", summary="The dishwasher cannot drain.", steps=["Clean the filter."],
                  warnings=[], followUp=[], retake="", sources=[])
    return ScanResult(**{**fields, **over})


def a_reply(**over) -> ChatReply:
    fields = dict(message="Hi!", steps=[], caution="", goal="", dishes=[], recipe=None, chips=[], sources=[])
    return ChatReply(**{**fields, **over})


class Berry:
    """Stands in for the model. Answers with `answers` in order, then with a
    plain valid reply of whichever shape was asked for."""

    def __init__(self):
        self.calls: list[dict] = []
        self.answers: list = []

    async def ask(self, **call) -> llm.Answer:
        self.calls.append(call)
        if self.answers:
            answer = self.answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        return llm.Answer(a_scan() if call["output"] is ScanResult else a_reply())


@pytest.fixture
def berry(monkeypatch) -> Berry:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    fake = Berry()
    monkeypatch.setattr(llm, "ask", fake.ask)
    return fake


# --- health -------------------------------------------------------------------

def test_health_says_the_service_is_open():
    body = client.get("/health").json()
    assert body["status"] == "ok" and body["paused"] is False and body["reason"] is None
    assert (body["model"], body["chat_model"]) == (config.MODEL, config.CHAT_MODEL)


def test_health_names_the_build_that_is_running(monkeypatch):
    monkeypatch.setattr(config, "COMMIT", "abc1234")
    assert client.get("/health").json()["commit"] == "abc1234"


@pytest.mark.parametrize("value", ["1", "true", "YES", " on "])
def test_health_reports_the_owners_pause(monkeypatch, value):
    monkeypatch.setenv("LIFELENS_PAUSED", value)
    body = client.get("/health").json()
    assert (body["paused"], body["reason"]) == (True, "maintenance")


def test_health_reports_a_spent_daily_budget(monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 0)
    body = client.get("/health").json()
    assert (body["paused"], body["reason"]) == (True, "capacity")


# --- scan ---------------------------------------------------------------------

def test_a_scan_returns_the_answer_in_the_contract(berry):
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 200
    assert r.json() == a_scan().model_dump()


def test_a_scan_hands_the_model_the_photo_the_mode_and_the_note(berry):
    client.post("/scan", json={**SCAN, "mode": "fixit", "note": "  Why is it beeping?  "})
    call = berry.calls[0]
    assert (call["model"], call["effort"], call["max_tokens"]) == (config.MODEL, config.EFFORT, config.MAX_TOKENS)
    assert call["output"] is ScanResult and call["web_search"] is False
    photo, words = call["messages"][0]["content"]
    assert photo == {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": FAKE_IMG}}
    assert words == {"type": "text", "text": "Why is it beeping?"}
    assert main.build_scan_prompt("fixit") .split("Today is")[0] in call["system"]


def test_a_scan_passes_on_where_and_when_the_person_is(berry):
    client.post("/scan", json={**SCAN, "locale": "en-IN", "time_zone": "Asia/Kolkata", "web_search": True})
    call = berry.calls[0]
    assert "en-IN" in call["system"] and "Asia/Kolkata" in call["system"] and "search the web" in call["system"]
    assert call["web_search"] is True


def test_a_scan_refuses_a_payload_that_is_not_base64(berry):
    r = client.post("/scan", json={**SCAN, "image_base64": "!" * 200})
    assert r.status_code == 400 and "base64" in r.json()["detail"]
    assert berry.calls == []


def test_a_scan_refuses_an_image_over_5_mb(berry):
    r = client.post("/scan", json={**SCAN, "image_base64": "A" * (main.MAX_IMAGE_BASE64 + 4)})
    assert r.status_code == 413
    assert berry.calls == []


def test_a_scan_says_plainly_when_the_server_has_no_key(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 500 and "ANTHROPIC_API_KEY" in r.json()["detail"]


def test_an_answer_resting_on_something_unreadable_is_not_called_sure(berry):
    berry.answers = [llm.Answer(a_scan(confidence="high", unclear=["The model number is cropped"]))]
    assert client.post("/scan", json=SCAN).json()["confidence"] == "medium"


def test_a_low_confidence_is_left_alone(berry):
    berry.answers = [llm.Answer(a_scan(confidence="low", unclear=["Everything is blurred"]))]
    assert client.post("/scan", json=SCAN).json()["confidence"] == "low"


def test_only_pages_the_search_returned_are_shown_as_sources(berry):
    real, invented = Source(title="USPS", url="https://usps.com/prices"), Source(title="?", url="https://made-up.example/")
    berry.answers = [llm.Answer(a_scan(sources=[real, invented]), searched=("https://www.usps.com/x",))]
    assert client.post("/scan", json={**SCAN, "web_search": True}).json()["sources"] == [real.model_dump()]


def test_sources_from_an_answer_that_never_searched_are_dropped(berry):
    berry.answers = [llm.Answer(a_scan(sources=[Source(title="USPS", url="https://usps.com/prices")]))]
    assert client.post("/scan", json=SCAN).json()["sources"] == []


def test_a_photo_the_model_declines_is_explained_not_faked(berry):
    berry.answers = [llm.Answer(None)]
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 422 and r.json()["detail"] == main.DECLINED_SCAN


# --- chat ---------------------------------------------------------------------

def test_a_chat_returns_the_reply_in_the_contract(berry):
    r = client.post("/chat", json=CHAT)
    assert r.status_code == 200
    assert r.json() == a_reply().model_dump()


def test_a_chat_uses_the_chat_model_the_tab_and_the_cache(berry):
    client.post("/chat", json={**CHAT, "tab": "cook", "web_search": True, "locale": "en-GB"})
    call = berry.calls[0]
    assert (call["model"], call["effort"], call["max_tokens"]) == (config.CHAT_MODEL, config.CHAT_EFFORT, config.CHAT_MAX_TOKENS)
    assert call["output"] is ChatReply and call["web_search"] is True and call["cache"] is True
    assert "kitchen" in call["system"] and "en-GB" in call["system"]


def test_a_chat_sends_photos_before_the_words_they_go_with(berry):
    client.post("/chat", json={"messages": [
        {"role": "user", "text": "What can I make?", "image_base64": FAKE_IMG, "media_type": "image/png"}]})
    photo, words = berry.calls[0]["messages"][0]["content"]
    assert photo["source"] == {"type": "base64", "media_type": "image/png", "data": FAKE_IMG}
    assert words == {"type": "text", "text": "What can I make?"}


def test_two_user_turns_in_a_row_become_one(berry):
    """After a failed turn the app resends the earlier message with the new one."""
    client.post("/chat", json={"messages": [{"role": "user", "text": "first"}, {"role": "user", "text": "second"}]})
    messages = berry.calls[0]["messages"]
    assert [m["role"] for m in messages] == ["user"]
    assert [part["text"] for part in messages[0]["content"]] == ["first", "second"]


def test_an_empty_reply_in_the_history_keeps_its_place(berry):
    client.post("/chat", json={"messages": [
        {"role": "user", "text": "hi"}, {"role": "assistant", "text": "  "}, {"role": "user", "text": "still there?"}]})
    messages = berry.calls[0]["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert messages[1]["content"] == [{"type": "text", "text": "..."}]


def test_a_user_message_needs_words_or_a_photo(berry):
    r = client.post("/chat", json={"messages": [{"role": "user", "text": "   "}]})
    assert r.status_code == 400
    assert berry.calls == []


def test_a_chat_refuses_an_image_over_5_mb(berry):
    r = client.post("/chat", json={"messages": [
        {"role": "user", "text": "look", "image_base64": "A" * (main.MAX_IMAGE_BASE64 + 4), "media_type": "image/jpeg"}]})
    assert r.status_code == 413
    assert berry.calls == []


def test_a_chat_says_plainly_when_the_server_has_no_key(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert client.post("/chat", json=CHAT).status_code == 500


def test_a_declined_chat_is_a_polite_reply(berry):
    berry.answers = [llm.Answer(None)]
    r = client.post("/chat", json=CHAT)
    assert r.status_code == 200 and r.json()["message"] == main.DECLINED_CHAT


def test_chat_sources_are_checked_against_the_search_too(berry):
    real = Source(title="State Dept", url="https://travel.state.gov/fees")
    berry.answers = [llm.Answer(a_reply(sources=[real, Source(title="?", url="https://nope.example/")]),
                                searched=("https://travel.state.gov/passports",))]
    assert client.post("/chat", json={**CHAT, "web_search": True}).json()["sources"] == [real.model_dump()]


# --- when the model call fails ------------------------------------------------

def test_a_failed_call_reaches_the_visitor_in_the_models_own_plain_words(berry):
    berry.answers = [llm.UpstreamError(503, llm.BUSY, retry_after=7, charged=False)]
    r = client.post("/chat", json=CHAT)
    assert (r.status_code, r.json()["detail"], r.headers["Retry-After"]) == (503, llm.BUSY, "7")


def test_a_call_that_cost_nothing_is_given_back_to_the_budget(berry, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    berry.answers = [llm.UpstreamError(502, llm.UNREACHABLE, charged=False)]
    assert client.post("/scan", json=SCAN).status_code == 502
    assert client.post("/scan", json=SCAN).status_code == 200


def test_a_call_that_may_have_been_billed_stays_spent(berry, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    berry.answers = [llm.UpstreamError(504, llm.TOO_SLOW)]
    assert client.post("/scan", json=SCAN).status_code == 504
    assert client.post("/scan", json=SCAN).status_code == 503


def test_an_account_problem_closes_the_service_instead_of_failing_every_request(berry):
    berry.answers = [llm.UpstreamError(503, llm.OFFLINE, charged=False, outage=True)]
    assert client.post("/chat", json=CHAT).status_code == 503
    health = client.get("/health").json()
    assert (health["paused"], health["reason"]) == (True, "unavailable")
    again = client.post("/chat", json=CHAT)
    assert (again.status_code, again.json()["detail"]) == (503, llm.OFFLINE)
    assert int(again.headers["Retry-After"]) <= config.OUTAGE_COOLDOWN
    assert len(berry.calls) == 1  # the model was not asked a second time


def test_a_bug_is_a_clean_500_with_the_security_headers(berry):
    berry.answers = [RuntimeError("boom")]
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 500 and r.json() == {"detail": main.BROKEN}
    assert r.headers["X-Content-Type-Options"] == "nosniff" and r.headers["X-Request-ID"]


# --- who may call -------------------------------------------------------------

def test_requests_within_the_limits_pass(berry):
    assert all(client.post("/scan", json=SCAN).status_code == 200 for _ in range(config.BURST_LIMIT))


def test_one_request_too_many_is_told_how_long_to_wait(berry):
    for _ in range(config.BURST_LIMIT):
        client.post("/scan", json=SCAN)
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 429
    assert 0 < int(r.headers["Retry-After"]) <= config.BURST_WINDOW
    assert "seconds" in r.json()["detail"]
    assert len(berry.calls) == config.BURST_LIMIT


def test_each_visitor_behind_the_proxy_has_their_own_allowance(berry):
    """The socket's peer is the proxy for everyone; the visitor is in the header."""
    def as_visitor(address: str):
        return client.post("/scan", json=SCAN, headers={"X-Forwarded-For": f"{address}, 76.76.21.9"})

    for _ in range(config.BURST_LIMIT):
        assert as_visitor("198.51.100.4").status_code == 200
    assert as_visitor("198.51.100.4").status_code == 429
    assert as_visitor("198.51.100.5").status_code == 200


def test_a_long_wait_is_given_in_minutes(berry, monkeypatch):
    monkeypatch.setattr(config, "RATE_LIMIT", 1)
    client.post("/scan", json=SCAN)
    assert "minutes" in client.post("/scan", json=SCAN).json()["detail"]


def test_the_owners_pause_turns_everyone_away_before_anything_else(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)  # the pause comes before the key check
    monkeypatch.setenv("LIFELENS_PAUSED", "true")
    for path, body in (("/scan", SCAN), ("/chat", CHAT)):
        r = client.post(path, json=body)
        assert r.status_code == 503 and "paused" in r.json()["detail"].lower()


def test_a_spent_daily_budget_turns_everyone_away_until_midnight(berry, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 2)
    assert client.post("/scan", json=SCAN).status_code == 200
    assert client.post("/chat", json=CHAT).status_code == 200
    r = client.post("/scan", json=SCAN)
    assert r.status_code == 503 and "daily capacity" in r.json()["detail"]
    assert 0 < int(r.headers["Retry-After"]) <= 24 * 3600


def test_a_request_refused_for_its_content_spends_no_budget(berry, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    assert client.post("/scan", json={**SCAN, "image_base64": "!" * 200}).status_code == 400
    assert client.post("/scan", json=SCAN).status_code == 200


# --- the envelope every response travels in -----------------------------------

@pytest.mark.parametrize("header", sorted(main.SECURITY_HEADERS))
def test_every_response_carries_the_security_headers(header):
    assert client.get("/health").headers[header] == main.SECURITY_HEADERS[header]


def test_errors_carry_them_too(berry):
    for _ in range(config.BURST_LIMIT):
        client.post("/scan", json=SCAN)
    refused = client.post("/scan", json=SCAN)
    assert refused.status_code == 429
    assert refused.headers["X-Content-Type-Options"] == "nosniff" and refused.headers["Cache-Control"] == "no-store"


def test_every_response_has_its_own_request_id():
    first, second = client.get("/health"), client.get("/health")
    assert first.headers["X-Request-ID"] and first.headers["X-Request-ID"] != second.headers["X-Request-ID"]


def test_a_body_over_the_limit_is_refused(berry, monkeypatch):
    monkeypatch.setattr(config, "MAX_BODY_BYTES", 1000)
    r = client.post("/scan", json={**SCAN, "note": "x" * 400, "image_base64": "A" * 2000})
    assert r.status_code == 413 and r.json() == {"detail": main.TOO_LARGE}
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert berry.calls == []


def test_a_body_that_declares_itself_too_large_is_refused_unread(monkeypatch):
    """Nothing is read into memory when the size is known up front."""
    monkeypatch.setattr(config, "MAX_BODY_BYTES", 1000)
    sent: list[dict] = []

    async def receive():
        raise AssertionError("the body must not be read")

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/chat", "raw_path": b"/chat", "query_string": b"",
             "headers": [(b"content-type", b"application/json"), (b"content-length", b"5000000")],
             "client": ("203.0.113.9", 1), "server": ("test", 80), "scheme": "http", "http_version": "1.1",
             "root_path": ""}
    asyncio.run(app(scope, receive, send))
    assert sent[0]["status"] == 413


def test_a_body_that_grows_past_the_limit_without_declaring_it_is_refused(monkeypatch):
    """A chunked upload has no Content-Length to check, so the bytes are counted."""
    monkeypatch.setattr(config, "MAX_BODY_BYTES", 1000)
    chunks = [b'{"messages": [{"role": "user", "text": "', b"x" * 600, b"x" * 600, b'"}]}']
    sent: list[dict] = []

    async def receive():
        body = chunks.pop(0)
        return {"type": "http.request", "body": body, "more_body": bool(chunks)}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/chat", "raw_path": b"/chat", "query_string": b"",
             "headers": [(b"content-type", b"application/json"), (b"transfer-encoding", b"chunked")],
             "client": ("203.0.113.9", 1), "server": ("test", 80), "scheme": "http", "http_version": "1.1",
             "root_path": ""}
    asyncio.run(app(scope, receive, send))
    assert sent[0]["type"] == "http.response.start" and sent[0]["status"] == 413


def test_the_interactive_docs_are_not_served():
    assert client.get("/docs").status_code == 404


# --- which websites may call --------------------------------------------------

def test_the_configured_origin_may_call():
    r = client.options("/scan", headers={"Origin": "http://localhost:5173", **PREFLIGHT})
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_an_origin_that_is_not_listed_gets_no_grant():
    r = client.options("/scan", headers={"Origin": "https://not-lifelens.example", **PREFLIGHT})
    assert "access-control-allow-origin" not in r.headers


@pytest.mark.parametrize(
    ("raw", "allowed"),
    [
        ("https://lifelens-two.vercel.app", ["https://lifelens-two.vercel.app"]),
        ("https://a.example, https://b.example ,", ["https://a.example", "https://b.example"]),
        ("*", []),
        ("https://a.example,*", ["https://a.example"]),
        ("", []),
    ],
)
def test_origins_are_an_exact_list_and_never_a_wildcard(raw, allowed):
    assert main._cors_origins(raw) == allowed


def test_limits_start_clean_for_every_test():
    assert limits.tracked() == 0
