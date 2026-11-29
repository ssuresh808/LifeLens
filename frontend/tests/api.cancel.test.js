import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { REQUEST_TIMEOUT_MS, TIMEOUT_MESSAGE, createClient } from "../src/api.js";
import { json } from "./helpers.js";

const realFetch = globalThis.fetch;
beforeEach(() => { mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 10, 20, 12) }); });
afterEach(() => { mock.timers.reset(); globalThis.fetch = realFetch; });

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** A status tracker that only writes down what it was told. */
function fakeStatus() {
  const told = [];
  return {
    told,
    get: () => "ready",
    checkIfUnsure: () => told.push("checkIfUnsure"),
    noteSuccess: () => told.push("noteSuccess"),
    noteFailure: () => { told.push("noteFailure"); return Promise.resolve("ready"); },
  };
}

/** A backend the test answers by hand. Honours the abort signal like fetch does. */
function backend() {
  const requests = [];
  const waiting = [];
  globalThis.fetch = (url, init = {}) => {
    requests.push({ url, init });
    return new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      const gone = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (init.signal?.aborted) gone();
      init.signal?.addEventListener("abort", gone);
    });
  };
  return { requests, answer: (res) => waiting.shift().resolve(res) };
}

const A_SCAN = { mode: "auto", mediaType: "image/jpeg", base64: "QUJD" };
const A_CHAT = { tab: "ask", webSearch: false, messages: [{ role: "user", text: "hi" }] };

test("aborting a request in flight rejects with an AbortError and leaves the status tracker alone", async () => {
  const status = fakeStatus();
  const api = backend();
  const { sendChat } = createClient(status);
  const ctl = new AbortController();

  const seen = assert.rejects(sendChat(A_CHAT, { signal: ctl.signal }), { name: "AbortError" });
  await settle();
  const before = [...status.told];
  ctl.abort();
  await seen;
  await settle();

  assert.deepEqual(status.told, before, "abort must not report success or failure");
  assert.ok(!status.told.includes("noteFailure"));
  assert.equal(api.requests.length, 1, "no health check follows an abort");
});

test("a signal that is already aborted never reaches the network or the tracker", async () => {
  const status = fakeStatus();
  const api = backend();
  const { scanImage } = createClient(status);
  const ctl = new AbortController();
  ctl.abort();

  await assert.rejects(scanImage(A_SCAN, { signal: ctl.signal }), { name: "AbortError" });

  assert.equal(api.requests.length, 0);
  assert.deepEqual(status.told, []);
});

test("aborting while the answer is still being read is an abort, not a failure", async () => {
  const status = fakeStatus();
  const api = backend();
  const { scanImage } = createClient(status);
  const ctl = new AbortController();

  const seen = assert.rejects(scanImage(A_SCAN, { signal: ctl.signal }), { name: "AbortError" });
  await settle();
  api.answer({
    ok: true, status: 200,
    json: () => new Promise((_, reject) => {
      ctl.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  });
  await settle();
  ctl.abort();
  await seen;

  assert.deepEqual(status.told, ["checkIfUnsure"]);
});

test("a request that runs past the timeout gives up with a plain message", async () => {
  const status = fakeStatus();
  const api = backend();
  const { sendChat } = createClient(status);

  const seen = assert.rejects(sendChat(A_CHAT), (err) => {
    assert.equal(err.message, "That took too long, so LifeLens stopped waiting. Try again.");
    assert.notEqual(err.name, "AbortError");
    return true;
  });
  await settle();
  mock.timers.tick(REQUEST_TIMEOUT_MS - 1);
  await settle();
  assert.equal(api.requests[0].init.signal.aborted, false);
  mock.timers.tick(1);
  await seen;

  assert.equal(api.requests[0].init.signal.aborted, true);
});

test("the timeout is 110 seconds and its message is exported", () => {
  assert.equal(REQUEST_TIMEOUT_MS, 110_000);
  assert.equal(TIMEOUT_MESSAGE, "That took too long, so LifeLens stopped waiting. Try again.");
});

test("a request that answers in time leaves no timeout behind", async () => {
  const status = fakeStatus();
  const api = backend();
  const { sendChat } = createClient(status);

  const out = sendChat(A_CHAT);
  await settle();
  api.answer(json({ message: "hi" }));
  assert.deepEqual(await out, { message: "hi" });
  mock.timers.tick(REQUEST_TIMEOUT_MS * 2);

  assert.equal(api.requests[0].init.signal.aborted, false);
});

test("the caller's signal and the timeout both reach fetch through one signal", async () => {
  const api = backend();
  const { sendChat } = createClient(fakeStatus());
  const ctl = new AbortController();

  const seen = assert.rejects(sendChat(A_CHAT, { signal: ctl.signal }), { name: "AbortError" });
  await settle();
  assert.equal(api.requests[0].init.signal.aborted, false);
  ctl.abort();
  await seen;
  assert.equal(api.requests[0].init.signal.aborted, true);
});
