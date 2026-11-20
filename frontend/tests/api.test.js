import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { scanImage, sendChat } from "../src/api.js";

const HEALTHY = { status: "ok", model: "claude-sonnet-4-6", paused: false };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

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
