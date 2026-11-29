import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { VERDICT_WAIT_MS, browserLocale, browserTimeZone, createClient } from "../src/api.js";
import { STALE_AFTER_MS, createApiStatus } from "../src/status.js";
import { HEALTHY, PAUSED, errorPage, json, suspendedPage } from "./helpers.js";

const realFetch = globalThis.fetch;
afterEach(() => { mock.timers.reset(); globalThis.fetch = realFetch; });

const NOON = Date.UTC(2026, 10, 20, 12, 0, 0);

/** Stand in for the backend: one handler per path, every request recorded. */
function serve(routes) {
  const calls = [];
  const table = { "/health": () => json(HEALTHY), ...routes };
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (!table[url]) throw new Error(`unexpected request to ${url}`);
    return table[url]();
  };
  return calls;
}

/** A client with a tracker of its own that has just heard from a healthy API.
 * Nothing is shared between tests, so one that fails cannot upset the next. */
async function client() {
  serve({});
  const status = createApiStatus();
  assert.equal(await status.check(), "ready");
  return { status, ...createClient(status) };
}

const posted = (calls, path) => calls.filter((c) => c.url === path && c.method === "POST");

const A_SCAN = { mode: "auto", mediaType: "image/jpeg", base64: "QUJD" };
const A_CHAT = { tab: "ask", webSearch: false, messages: [{ role: "user", text: "hi" }] };

/** Let pending promise chains run. setImmediate is never mocked here. */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

// ---- What goes over the wire ----

test("scanImage posts the scan contract to /scan and returns the parsed result", async () => {
  const { scanImage } = await client();
  const result = { category: "Bill", title: "Water bill", confidence: "high", summary: "Due Friday." };
  const calls = serve({ "/scan": () => json(result) });

  const got = await scanImage({
    mode: "document", mediaType: "image/jpeg", base64: "QUJD", note: "when is it due?", webSearch: true,
  });

  assert.deepEqual(got, result);
  assert.deepEqual(posted(calls, "/scan").map((c) => c.body), [{
    mode: "document",
    media_type: "image/jpeg",
    image_base64: "QUJD",
    note: "when is it due?",
    web_search: true,
  }]);
});

test("sendChat replays Berry's past reply as the compact JSON he produced", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "Here you go." }) });
  const messages = [
    { role: "user", text: "eggs, rice" },
    { role: "assistant", reply: {
      message: "Try these.", dishes: [{ name: "Fried rice" }], recipe: null, chips: [], goal: "", sources: [],
    } },
    { role: "user", text: "the first one" },
  ];

  const reply = await sendChat({ tab: "cook", webSearch: false, messages });

  assert.deepEqual(reply, { message: "Here you go." });
  assert.deepEqual(posted(calls, "/chat").map((c) => c.body), [{
    tab: "cook",
    web_search: false,
    messages: [
      { role: "user", text: "eggs, rice" },
      { role: "assistant", text: '{"message":"Try these.","dishes":[{"name":"Fried rice"}]}' },
      { role: "user", text: "the first one" },
    ],
  }]);
});

test("sendChat sends only the 30 most recent messages", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  // All user turns, so trimming a leading Berry turn cannot hide the cap.
  const messages = Array.from({ length: 35 }, (_, i) => ({ role: "user", text: `m${i}` }));

  await sendChat({ tab: "ask", webSearch: false, messages });

  const wire = posted(calls, "/chat")[0].body.messages;
  assert.equal(wire.length, 30);
  assert.deepEqual(wire[0], { role: "user", text: "m5" });
  assert.deepEqual(wire[29], { role: "user", text: "m34" });
});

test("sendChat never opens on Berry's turn", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  // 31 turns, user first: m0 (user), m1 (Berry), ... m30 (user). The 30 most
  // recent start on Berry's m1, which must go so the first role is "user".
  const messages = Array.from({ length: 31 }, (_, i) =>
    i % 2 === 0 ? { role: "user", text: `m${i}` } : { role: "assistant", text: `m${i}` });

  await sendChat({ tab: "ask", webSearch: false, messages });

  const wire = posted(calls, "/chat")[0].body.messages;
  assert.equal(wire.length, 29);
  assert.deepEqual(wire[0], { role: "user", text: "m2" });
  assert.deepEqual(wire[28], { role: "user", text: "m30" });
});

test("sendChat sends only the two most recent photos", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const photo = (name) => ({ base64: name, mediaType: "image/jpeg" });
  const messages = [
    { role: "user", text: "first", image: photo("AAAA") },
    { role: "assistant", text: "noted" },
    { role: "user", text: "second", image: photo("BBBB") },
    { role: "assistant", text: "noted" },
    { role: "user", text: "third", image: photo("CCCC") },
  ];

  await sendChat({ tab: "ask", webSearch: true, messages });

  assert.deepEqual(posted(calls, "/chat")[0].body.messages, [
    { role: "user", text: "first" },
    { role: "assistant", text: "noted" },
    { role: "user", text: "second", image_base64: "BBBB", media_type: "image/jpeg" },
    { role: "assistant", text: "noted" },
    { role: "user", text: "third", image_base64: "CCCC", media_type: "image/jpeg" },
  ]);
});

test("sendChat adds the app context to the outgoing copy only", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const messages = [{ role: "user", text: "eggs" }];

  await sendChat({
    tab: "cook", webSearch: false, messages,
    context: "[Meal preferences selected in the app: cooking for two]",
  });

  assert.equal(
    posted(calls, "/chat")[0].body.messages[0].text,
    "eggs\n\n[Meal preferences selected in the app: cooking for two]",
  );
  assert.deepEqual(messages, [{ role: "user", text: "eggs" }]);
});

// ---- When the API answers, but with a no ----

test("a rejected request surfaces the server's own message", async () => {
  const { scanImage } = await client();
  serve({ "/scan": () => json({ detail: "Rate limit reached. Please slow down." }, 429) });

  await assert.rejects(scanImage(A_SCAN), { message: "Rate limit reached. Please slow down." });
});

test("a rejection the API chose to send does not set off a status check", async () => {
  const { scanImage, status } = await client();
  const calls = serve({ "/scan": () => json({ detail: "Rate limit reached. Please slow down." }, 429) });

  await assert.rejects(scanImage(A_SCAN));
  await settle();

  assert.deepEqual(calls.map((c) => c.url), ["/scan"]);
  assert.equal(status.get(), "ready");
});

test("a validation error is reported in the server's words, not as [object Object]", async () => {
  const { sendChat } = await client();
  serve({ "/chat": () => json({ detail: [{
    type: "string_too_long", loc: ["body", "messages", 0, "text"],
    msg: "String should have at most 4000 characters", input: "x", ctx: { max_length: 4000 },
  }] }, 422) });

  await assert.rejects(sendChat(A_CHAT), { message: "String should have at most 4000 characters" });
});

test("a server error the API explains is passed on, and the app stays up", async () => {
  const { sendChat, status } = await client();
  serve({ "/chat": () => json({ detail: "The AI model is unavailable right now." }, 502) });

  await assert.rejects(sendChat(A_CHAT), { message: "The AI model is unavailable right now." });

  assert.equal(status.get(), "ready");
});

test("an error with no readable body, from an API that is otherwise fine, names what failed and the status", async () => {
  const { scanImage, sendChat } = await client();
  const brokenPage = () => new Response("<html>Internal Server Error</html>", { status: 500 });
  serve({ "/scan": brokenPage, "/chat": brokenPage });

  await assert.rejects(scanImage(A_SCAN), { message: "Scan failed (500)" });
  await assert.rejects(sendChat(A_CHAT), { message: "Chat failed (500)" });
});

// ---- When the API may be gone: the visitor is told what happened, in words ----

test("a request that hits a suspended API takes the app offline and says so, with no raw status", async () => {
  const { sendChat, status } = await client();
  serve({ "/chat": suspendedPage, "/health": suspendedPage });

  await assert.rejects(sendChat(A_CHAT), (err) => {
    assert.match(err.message, /offline/i);
    assert.doesNotMatch(err.message, /503|failed/i);
    return true;
  });

  assert.equal(status.get(), "offline");
});

test("a request that hits a paused API passes on the API's own words and takes the app offline", async () => {
  const { scanImage, status } = await client();
  serve({
    "/scan": () => json({ detail: "LifeLens is paused for maintenance. Please check back soon." }, 503),
    "/health": () => json(PAUSED),
  });

  await assert.rejects(scanImage(A_SCAN), { message: "LifeLens is paused for maintenance. Please check back soon." });

  assert.equal(status.get(), "offline");
});

test("an error page that arrives while the host is still booting is reported as waking up", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON });
  const { sendChat } = await client();
  serve({ "/chat": () => errorPage(502), "/health": () => new Promise(() => {}) });

  const failed = assert.rejects(sendChat(A_CHAT), (err) => {
    assert.match(err.message, /waking up/i);
    assert.doesNotMatch(err.message, /502|failed/i);
    return true;
  });
  await settle();
  mock.timers.tick(100); // not long enough for anyone to know why it failed
  await settle();
  mock.timers.tick(VERDICT_WAIT_MS);

  await failed;
});

test("a server error with no connection behind it is reported as a connection problem", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON });
  const { sendChat, status } = await client();
  serve({ "/chat": () => errorPage(502), "/health": () => { throw new TypeError("Failed to fetch"); } });

  const failed = assert.rejects(sendChat(A_CHAT), (err) => {
    assert.match(err.message, /connection/i);
    return true;
  });
  await settle();
  mock.timers.tick(VERDICT_WAIT_MS);

  await failed;
  assert.equal(status.get(), "unreachable");
});

test("a dropped connection is reported in plain words, not as a raw fetch error", async () => {
  const { scanImage } = await client();
  serve({ "/scan": () => { throw new TypeError("Failed to fetch"); } });

  await assert.rejects(scanImage(A_SCAN), (err) => {
    assert.match(err.message, /connection/i);
    assert.doesNotMatch(err.message, /failed to fetch/i);
    return true;
  });
});

test("a dropped connection sends the app to check on the API", async () => {
  const { scanImage } = await client();
  const calls = serve({ "/scan": () => { throw new TypeError("Failed to fetch"); } });

  await assert.rejects(scanImage(A_SCAN));

  assert.deepEqual(calls.map((c) => c.url), ["/scan", "/health"]);
});

test("a 200 that is not JSON is not taken for the API, and is reported in plain words", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => new Response("<!DOCTYPE html><title>Loading</title>", { status: 200 }) });

  await assert.rejects(sendChat(A_CHAT), (err) => {
    assert.match(err.message, /unreadable/i);
    assert.doesNotMatch(err.message, /token|JSON|DOCTYPE/i);
    return true;
  });

  assert.deepEqual(calls.map((c) => c.url), ["/chat", "/health"]);
});

// ---- Keeping the tracker's picture fresh ----

test("after a long idle, the next request also checks on the API", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOON });
  const { sendChat } = await client();
  mock.timers.tick(STALE_AFTER_MS);
  const calls = serve({ "/chat": () => json({ message: "Morning!" }) });

  await sendChat(A_CHAT);
  await settle();

  assert.deepEqual(calls.map((c) => c.url).sort(), ["/chat", "/health"]);
});

test("each working request counts as contact, so steady use never re-checks", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOON });
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "Hi!" }) });

  mock.timers.tick(STALE_AFTER_MS - 1);
  await sendChat(A_CHAT);
  mock.timers.tick(STALE_AFTER_MS - 1);
  await sendChat(A_CHAT);
  await settle();

  assert.deepEqual(calls.map((c) => c.url), ["/chat", "/chat"]);
});

// ---- Locale, time zone, and the server's length limits ----

const FIXED_ENV = { locale: () => "fr-CA", timeZone: () => "America/Toronto" };

/** A client with injected locale and time zone readers. */
async function clientWith(env) {
  serve({});
  const status = createApiStatus();
  await status.check();
  return createClient(status, env);
}

test("both bodies carry the visitor's locale and time zone when the browser has them", async () => {
  const { scanImage, sendChat } = await clientWith(FIXED_ENV);
  const calls = serve({ "/scan": () => json({}), "/chat": () => json({ message: "ok" }) });

  await scanImage(A_SCAN);
  await sendChat(A_CHAT);

  for (const path of ["/scan", "/chat"]) {
    assert.equal(posted(calls, path)[0].body.locale, "fr-CA");
    assert.equal(posted(calls, path)[0].body.time_zone, "America/Toronto");
  }
});

test("locale and time zone are left out when unavailable, not sent empty", async () => {
  const { scanImage, sendChat } = await clientWith({ locale: () => undefined, timeZone: () => "" });
  const calls = serve({ "/scan": () => json({}), "/chat": () => json({ message: "ok" }) });

  await scanImage(A_SCAN);
  await sendChat(A_CHAT);

  for (const path of ["/scan", "/chat"]) {
    assert.ok(!("locale" in posted(calls, path)[0].body));
    assert.ok(!("time_zone" in posted(calls, path)[0].body));
  }
});

test("the default readers give a string or nothing, and never throw", () => {
  for (const read of [browserLocale, browserTimeZone]) {
    const got = read();
    assert.ok(got === undefined || typeof got === "string");
  }
});

test("a user turn is never longer than 4,000 characters", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const messages = [
    { role: "user", text: "a".repeat(9000) },
    { role: "assistant", text: "fine" },
    { role: "user", text: "b".repeat(4001) },
  ];

  await sendChat({ tab: "ask", webSearch: false, messages });

  const wire = posted(calls, "/chat")[0].body.messages;
  assert.equal(wire[0].text.length, 4000);
  assert.equal(wire[2].text.length, 4000);
});

test("a long message with app context is cut to fit and keeps the context whole", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const context = "[Meal preferences selected in the app: cooking for two]";

  await sendChat({ tab: "cook", webSearch: false, messages: [{ role: "user", text: "x".repeat(5000) }], context });

  const text = posted(calls, "/chat")[0].body.messages[0].text;
  assert.ok(text.length <= 4000);
  assert.ok(text.endsWith(`\n\n${context}`));
});

test("an assistant turn that fits is replayed whole", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const reply = { message: "m".repeat(1000), chips: ["more"] };

  await sendChat({ tab: "ask", webSearch: false, messages: [
    { role: "user", text: "q" }, { role: "assistant", reply }, { role: "user", text: "again" },
  ] });

  assert.equal(posted(calls, "/chat")[0].body.messages[1].text, JSON.stringify(reply));
});

test("an assistant reply too long for the server is replayed as its message alone, cut to fit", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const reply = { message: "Here is a recipe.", recipe: { steps: ["s".repeat(25000)] } };
  const wordy = { message: "\"quoted\" ".repeat(4000) }; // escaping makes the JSON longer than the text

  await sendChat({ tab: "ask", webSearch: false, messages: [
    { role: "user", text: "q" }, { role: "assistant", reply },
    { role: "user", text: "r" }, { role: "assistant", reply: wordy },
    { role: "user", text: "again" },
  ] });

  const wire = posted(calls, "/chat")[0].body.messages;
  assert.deepEqual(JSON.parse(wire[1].text), { message: "Here is a recipe." });
  assert.ok(wire[3].text.length <= 20000);
  assert.ok(wire[3].text.length > 19000, "should use most of the allowance");
  const cut = JSON.parse(wire[3].text);
  assert.deepEqual(Object.keys(cut), ["message"]);
  assert.ok(cut.message.startsWith("\"quoted\" "));
});

test("an assistant turn kept as plain text is capped too", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });

  await sendChat({ tab: "ask", webSearch: false, messages: [
    { role: "user", text: "q" }, { role: "assistant", text: "z".repeat(30000) }, { role: "user", text: "again" },
  ] });

  assert.equal(posted(calls, "/chat")[0].body.messages[1].text.length, 20000);
});

test("a photo reloaded from storage has no base64, so it goes as text and keeps the photo allowance", async () => {
  const { sendChat } = await client();
  const calls = serve({ "/chat": () => json({ message: "ok" }) });
  const photo = (name) => ({ base64: name, mediaType: "image/jpeg" });
  const messages = [
    { role: "user", text: "one", image: photo("AAAA") },
    { role: "assistant", text: "noted" },
    { role: "user", text: "two", image: photo("BBBB") },
    { role: "assistant", text: "noted" },
    { role: "user", text: "stored", image: { thumb: "data:image/jpeg;base64,xx", mediaType: "image/jpeg" } },
  ];

  await sendChat({ tab: "ask", webSearch: false, messages });

  const wire = posted(calls, "/chat")[0].body.messages;
  assert.deepEqual(wire[4], { role: "user", text: "stored" });
  assert.equal(wire[2].image_base64, "BBBB");
  assert.equal(wire[0].image_base64, "AAAA");
});
