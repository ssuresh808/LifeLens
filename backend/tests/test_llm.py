"""The model call: what is sent, how an answer is read, and what each kind of
failure tells the visitor. The SDK client is replaced by a scripted fake; the
errors are the SDK's own classes."""

import asyncio
import json
from types import SimpleNamespace

import anthropic
import httpx2
import pytest

from app import config, llm
from app.models import ChatReply, Source

REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
REPLY = {"message": "Hi!", "steps": [], "caution": "", "goal": "", "dishes": [], "recipe": None,
         "chips": [], "sources": []}


def text(body) -> SimpleNamespace:
    return SimpleNamespace(type="text", text=body if isinstance(body, str) else json.dumps(body))


def search_result(*urls: str) -> SimpleNamespace:
    return SimpleNamespace(type="web_search_tool_result", content=[SimpleNamespace(url=url) for url in urls])


def message(*content, stop: str = "end_turn") -> SimpleNamespace:
    usage = SimpleNamespace(input_tokens=10, output_tokens=5, cache_read_input_tokens=0,
                            cache_creation_input_tokens=0, server_tool_use=None)
    return SimpleNamespace(stop_reason=stop, content=list(content) or [text(REPLY)], usage=usage,
                           model="claude-test", id="msg_test")


def status_error(cls, status: int, said: str = "no", headers: dict | None = None):
    response = httpx2.Response(status, headers=headers or {}, request=REQUEST)
    return cls(said, response=response, body={"type": "error", "error": {"message": said}})


class _Stream:
    def __init__(self, outcome):
        self.outcome = outcome

    async def __aenter__(self):
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self

    async def __aexit__(self, *exc):
        return False

    async def get_final_message(self):
        if callable(self.outcome):
            return await self.outcome()
        return self.outcome


class _Messages:
    def __init__(self, name: str, script: list, calls: list):
        self.name, self.script, self.calls = name, script, calls

    def stream(self, **request):
        self.calls.append((self.name, request))
        return _Stream(self.script.pop(0))


class FakeClient:
    """Answers each call with the next item of `script`: a message, or an error to raise."""

    def __init__(self, *script):
        self.calls: list[tuple[str, dict]] = []
        script = list(script)
        self.messages = _Messages("stable", script, self.calls)
        self.beta = SimpleNamespace(messages=_Messages("beta", script, self.calls))


@pytest.fixture
def model(monkeypatch):
    def install(*script) -> FakeClient:
        client = FakeClient(*script)
        monkeypatch.setattr(llm, "_client", client)
        return client
    return install


def ask(**over):
    call = dict(model="claude-other", effort="low", max_tokens=1000, system="Be Berry.",
                messages=[{"role": "user", "content": [{"type": "text", "text": "hi"}]}], output=ChatReply)
    call.update(over)
    return asyncio.run(llm.ask(**call))


def failure(**over) -> llm.UpstreamError:
    with pytest.raises(llm.UpstreamError) as caught:
        ask(**over)
    return caught.value


# --- what is sent -------------------------------------------------------------

def test_the_request_carries_the_question_and_holds_the_answer_to_the_schema(model):
    client = model(message())
    ask()
    _, sent = client.calls[0]
    assert (sent["model"], sent["max_tokens"], sent["system"]) == ("claude-other", 1000, "Be Berry.")
    assert sent["messages"][0]["content"][0]["text"] == "hi"
    assert sent["output_config"]["effort"] == "low"
    schema = sent["output_config"]["format"]["schema"]
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert schema["required"][0] == "message" and schema["additionalProperties"] is False
    assert "tools" not in sent and "cache_control" not in sent


def test_web_search_is_offered_only_when_asked_for_and_is_capped(model):
    client = model(message())
    ask(web_search=True)
    assert client.calls[0][1]["tools"] == [
        {"type": llm.WEB_SEARCH_TOOL, "name": "web_search", "max_uses": config.WEB_SEARCH_MAX_USES}
    ]


def test_a_conversation_is_marked_for_caching_when_asked(model):
    client = model(message())
    ask(cache=True)
    assert client.calls[0][1]["cache_control"] == {"type": "ephemeral"}


@pytest.mark.parametrize("name", sorted(llm.FALLBACK_MODELS))
def test_models_with_safety_classifiers_opt_in_to_a_fallback(model, name):
    client = model(message())
    ask(model=name)
    endpoint, sent = client.calls[0]
    assert endpoint == "beta"
    assert sent["fallbacks"] == "default" and sent["betas"] == [llm.FALLBACK_BETA]


def test_other_models_use_the_plain_endpoint(model):
    client = model(message())
    ask(model="claude-sonnet-4-6")
    endpoint, sent = client.calls[0]
    assert endpoint == "stable" and "fallbacks" not in sent and "betas" not in sent


def test_a_refused_fallback_opt_in_is_dropped_and_the_question_still_answered(model):
    refused = status_error(anthropic.BadRequestError, 400, "fallbacks: unknown beta value")
    client = model(refused, message(), message())
    assert ask(model="claude-opus-5-5").output.message == "Hi!"
    assert [endpoint for endpoint, _ in client.calls] == ["beta", "stable"]
    ask(model="claude-opus-5-5")  # and it is not tried again
    assert client.calls[2][0] == "stable"


def test_a_bad_request_that_is_not_about_the_fallback_is_not_retried(model):
    client = model(status_error(anthropic.BadRequestError, 400, "image exceeds the maximum size"))
    assert failure(model="claude-opus-5-5").detail == llm.REJECTED
    assert len(client.calls) == 1


# --- how an answer is read ----------------------------------------------------

def test_the_answer_comes_back_as_the_model_it_was_asked_for(model):
    model(message(text({**REPLY, "message": "Dinner is sorted.", "chips": ["Spicier"]})))
    answer = ask()
    assert isinstance(answer.output, ChatReply)
    assert (answer.output.message, answer.output.chips) == ("Dinner is sorted.", ["Spicier"])
    assert answer.searched == ()


def test_the_answer_is_the_last_thing_the_model_wrote(model):
    model(message(text("Let me look that up."), search_result("https://a.example/x"), text(REPLY)))
    assert ask().output.message == "Hi!"


def test_pages_the_search_returned_are_reported(model):
    failed_search = SimpleNamespace(type="web_search_tool_result", content=SimpleNamespace(error_code="max_uses_exceeded"))
    model(message(search_result("https://a.example/x", "https://b.example/y"), failed_search, text(REPLY)))
    assert ask(web_search=True).searched == ("https://a.example/x", "https://b.example/y")


def test_a_declined_request_is_an_answer_with_no_output(model):
    model(message(text(""), stop="refusal"))
    assert ask().output is None


def test_a_cut_off_answer_says_so(model):
    model(message(text('{"message": "This is going to be a long'), stop="max_tokens"))
    error = failure()
    assert (error.status, error.detail) == (502, llm.CUT_OFF)


def test_an_answer_that_does_not_fit_the_contract_is_not_passed_on(model):
    model(message(text('{"message": 7}')))
    error = failure()
    assert (error.status, error.detail) == (502, llm.UNREADABLE)


def test_a_paused_search_turn_is_picked_up_where_it_stopped(model):
    paused = message(SimpleNamespace(type="server_tool_use", name="web_search"), search_result("https://a.example/x"),
                     stop="pause_turn")
    client = model(paused, message(search_result("https://b.example/y"), text(REPLY)))
    answer = ask(web_search=True)
    assert answer.output.message == "Hi!"
    assert answer.searched == ("https://a.example/x", "https://b.example/y")
    resumed = client.calls[1][1]["messages"]
    assert [m["role"] for m in resumed] == ["user", "assistant"]
    assert resumed[-1]["content"] == paused.content


def test_a_search_turn_that_keeps_pausing_is_given_up_on(model):
    paused = message(SimpleNamespace(type="server_tool_use", name="web_search"), stop="pause_turn")
    client = model(*[paused] * (llm.MAX_RESUMES + 1))
    assert failure(web_search=True).status == 504
    assert len(client.calls) == llm.MAX_RESUMES + 1


# --- what each failure tells the visitor --------------------------------------

@pytest.mark.parametrize(
    ("error", "status", "detail", "outage"),
    [
        (status_error(anthropic.RateLimitError, 429), 503, llm.BUSY, False),
        (status_error(anthropic.OverloadedError, 529), 503, llm.BUSY, False),
        (status_error(anthropic.InternalServerError, 500), 503, llm.BUSY, False),
        (status_error(anthropic.BadRequestError, 400, "messages: roles must alternate"), 502, llm.REJECTED, False),
        (status_error(anthropic.RequestTooLargeError, 413), 502, llm.REJECTED, False),
        (status_error(anthropic.AuthenticationError, 401, "invalid x-api-key"), 503, llm.OFFLINE, True),
        (status_error(anthropic.PaymentRequiredError, 402), 503, llm.OFFLINE, True),
        (status_error(anthropic.PermissionDeniedError, 403), 503, llm.OFFLINE, True),
        (status_error(anthropic.NotFoundError, 404, "model: claude-typo"), 503, llm.OFFLINE, True),
        (status_error(anthropic.EnforcedSpendLimitReachedError, 429), 503, llm.OFFLINE, True),
        (status_error(anthropic.BadRequestError, 400, "Your credit balance is too low to access the API."), 503, llm.OFFLINE, True),
    ],
)
def test_a_refusal_from_the_model_api_is_put_in_plain_words(model, error, status, detail, outage):
    model(error)
    caught = failure()
    assert (caught.status, caught.detail, caught.outage) == (status, detail, outage)
    assert caught.charged is False  # the API bills nothing for a call it refused


def test_a_busy_model_passes_on_how_long_to_wait(model):
    model(status_error(anthropic.RateLimitError, 429, headers={"retry-after": "7"}))
    assert failure().retry_after == 7


@pytest.mark.parametrize(("header", "seconds"), [("", 10), ("soon", 10), ("0", 1), ("86400", 120)])
def test_the_wait_is_kept_sensible(model, header, seconds):
    model(status_error(anthropic.OverloadedError, 529, headers={"retry-after": header}))
    assert failure().retry_after == seconds


def test_an_unreachable_model_costs_nothing(model):
    model(anthropic.APIConnectionError(request=REQUEST))
    caught = failure()
    assert (caught.status, caught.detail, caught.charged) == (502, llm.UNREACHABLE, False)


def test_a_model_that_goes_quiet_is_a_timeout_and_may_have_been_billed(model):
    model(anthropic.APITimeoutError(REQUEST))
    caught = failure()
    assert (caught.status, caught.detail, caught.charged) == (504, llm.TOO_SLOW, True)


def _midway(error):
    """A stream that opens fine and then fails while the answer is arriving."""
    async def fail():
        raise error
    return fail


def test_a_stall_after_the_answer_started_is_a_timeout(model):
    model(_midway(httpx2.ReadTimeout("no bytes for 60s")))
    caught = failure()
    assert (caught.status, caught.detail, caught.charged) == (504, llm.TOO_SLOW, True)


def test_a_connection_dropped_mid_answer_is_put_in_plain_words(model):
    model(_midway(httpx2.RemoteProtocolError("peer closed connection")))
    caught = failure()
    assert (caught.status, caught.detail, caught.charged) == (502, llm.UNREACHABLE, True)


@pytest.mark.parametrize(
    ("kind", "status", "detail"),
    [("overloaded_error", 503, llm.BUSY), ("api_error", 503, llm.BUSY), ("invalid_request_error", 502, llm.REJECTED)],
)
def test_an_error_sent_inside_a_stream_is_read_from_its_body_not_its_status(model, kind, status, detail):
    """The stream had already answered 200, so the status code says nothing."""
    response = httpx2.Response(200, request=REQUEST)
    model(_midway(anthropic.APIStatusError("stream error", response=response, body={"type": "error", "error": {"type": kind, "message": "x"}})))
    caught = failure()
    assert (caught.status, caught.detail) == (status, detail)


def test_the_whole_call_has_a_deadline(model, monkeypatch):
    async def never():
        await asyncio.sleep(30)

    monkeypatch.setattr(config, "UPSTREAM_DEADLINE", 0.02)
    model(never)
    caught = failure()
    assert (caught.status, caught.detail) == (504, llm.TOO_SLOW)


# --- sources ------------------------------------------------------------------

def _sources(*urls: str) -> list[Source]:
    return [Source(title=f"page {i}", url=url) for i, url in enumerate(urls)]


def test_a_source_is_kept_when_the_search_returned_that_site():
    searched = ["https://www.usps.com/ship/first-class-mail.htm", "https://travel.state.gov/passports"]
    kept = llm.searched_only(_sources("https://usps.com/prices", "https://TRAVEL.state.gov/fees"), searched)
    assert [s.url for s in kept] == ["https://usps.com/prices", "https://TRAVEL.state.gov/fees"]


def test_a_source_the_search_never_returned_is_dropped():
    kept = llm.searched_only(_sources("https://usps.com/a", "https://made-up.example/usps"), ["https://www.usps.com/x"])
    assert [s.url for s in kept] == ["https://usps.com/a"]


def test_without_a_search_there_are_no_sources():
    assert llm.searched_only(_sources("https://usps.com/a"), []) == []


@pytest.mark.parametrize("url", ["javascript:alert(1)", "ftp://usps.com/a", "usps.com/a", "", "https://[broken"])
def test_only_web_links_are_sources(url):
    assert llm.searched_only(_sources(url), ["https://usps.com/x", "ftp://usps.com/y"]) == []


def test_sources_are_not_repeated_and_are_capped():
    urls = [f"https://usps.com/{i}" for i in range(9)]
    kept = llm.searched_only(_sources(urls[0], *urls), ["https://usps.com/"])
    assert [s.url for s in kept] == urls[: llm.MAX_SOURCES]
