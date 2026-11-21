import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { scanImage, sendChat } from "../src/api.js";
import { STALE_AFTER_MS, apiStatus } from "../src/status.js";
import { HEALTHY, json, suspendedPage } from "./helpers.js";

const realFetch = globalThis.fetch;
afterEach(() => { mock.timers.reset(); globalThis.fetch = realFetch; });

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

const posted = (calls, path) => calls.filter((c) => c.url === path && c.method === "POST");

const A_SCAN = { mode: "auto", mediaType: "image/jpeg", base64: "QUJD" };
const A_CHAT = { tab: "ask", webSearch: false, messages: [{ role: "user", text: "hi" }] };

/** Let the background status check a failed request sets off run to its end. */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

// The app shares one status tracker, so every test starts from a healthy API.
beforeEach(async () => {
  serve({});
  assert.equal(await apiStatus.check(), "ready");
});

test("scanImage posts the scan contract to /scan and returns the parsed result", async () => {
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

test("a rejected request surfaces the server's own message", async () => {
  serve({ "/scan": () => json({ detail: "Rate limit reached. Please slow down." }, 429) });

  await assert.rejects(
    scanImage({ mode: "auto", mediaType: "image/jpeg", base64: "QUJD" }),
    { message: "Rate limit reached. Please slow down." },
  );
});

test("an error with no readable body names what failed and the status", async () => {
  const errorPage = () => new Response("<html>Internal Server Error</html>", { status: 500 });
  serve({ "/scan": errorPage, "/chat": errorPage });

  await assert.rejects(
    scanImage({ mode: "auto", mediaType: "image/jpeg", base64: "QUJD" }),
    { message: "Scan failed (500)" },
  );
  await assert.rejects(
    sendChat({ tab: "ask", webSearch: false, messages: [{ role: "user", text: "hi" }] }),
    { message: "Chat failed (500)" },
  );
});

test("a dropped connection is reported in plain words, not as a raw fetch error", async () => {
  serve({ "/scan": () => { throw new TypeError("Failed to fetch"); } });

  await assert.rejects(scanImage(A_SCAN), (err) => {
    assert.match(err.message, /connection/i);
    assert.doesNotMatch(err.message, /failed to fetch/i);
    return true;
  });
});

test("a request that hits a suspended API takes the app offline", async () => {
  serve({ "/chat": suspendedPage, "/health": suspendedPage });

  await assert.rejects(sendChat(A_CHAT), { message: "Chat failed (503)" });
  await settle();

  assert.equal(apiStatus.get(), "offline");
});

test("a dropped connection sends the app to check on the API", async () => {
  const calls = serve({ "/scan": () => { throw new TypeError("Failed to fetch"); } });

  await assert.rejects(scanImage(A_SCAN));
  await settle();

  assert.deepEqual(calls.map((c) => c.url), ["/scan", "/health"]);
});

test("a rejection the API chose to send does not set off a status check", async () => {
  const calls = serve({ "/scan": () => json({ detail: "Rate limit reached. Please slow down." }, 429) });

  await assert.rejects(scanImage(A_SCAN));
  await settle();

  assert.deepEqual(calls.map((c) => c.url), ["/scan"]);
  assert.equal(apiStatus.get(), "ready");
});

test("after a long idle, the next request also checks on the API", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 20, 15, 0, 0) });
  serve({});
  await apiStatus.check();
  mock.timers.tick(STALE_AFTER_MS);
  const calls = serve({ "/chat": () => json({ message: "Morning!" }) });

  await sendChat(A_CHAT);
  await settle();

  assert.deepEqual(calls.map((c) => c.url).sort(), ["/chat", "/health"]);
});

test("each working request counts as contact, so steady use never re-checks", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 20, 15, 0, 0) });
  serve({});
  await apiStatus.check();
  const calls = serve({ "/chat": () => json({ message: "Hi!" }) });

  mock.timers.tick(STALE_AFTER_MS - 1);
  await sendChat(A_CHAT);
  mock.timers.tick(STALE_AFTER_MS - 1);
  await sendChat(A_CHAT);
  await settle();

  assert.deepEqual(calls.map((c) => c.url), ["/chat", "/chat"]);
});
