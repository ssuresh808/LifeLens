import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  GIVE_UP_AFTER_MS, RETRY_DELAY_MS, STALE_AFTER_MS, WAKING_AFTER_MS, createApiStatus, viewFor,
} from "../src/status.js";
import { HEALTHY, PAUSED, json, suspendedPage } from "./helpers.js";

const realFetch = globalThis.fetch;
const START = Date.UTC(2026, 10, 20, 15, 0, 0);
beforeEach(() => { mock.timers.enable({ apis: ["setTimeout", "Date"], now: START }); });
afterEach(() => { mock.timers.reset(); globalThis.fetch = realFetch; });

/** A backend the test answers by hand, so slow and failed responses can be staged. */
function backend() {
  const waiting = [];  // requests not answered yet, oldest first
  const requests = []; // every path asked for
  const options = [];  // how each one was asked
  globalThis.fetch = (url, init = {}) => {
    requests.push(url);
    options.push(init);
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      waiting.push(entry);
      init.signal?.addEventListener("abort", () => {
        waiting.splice(waiting.indexOf(entry), 1);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });
  };
  const next = () => {
    assert.ok(waiting.length > 0, "no request is waiting for an answer");
    return waiting.shift();
  };
  return {
    requests,
    options,
    waiting,
    answer: (response) => next().resolve(response),
    drop: () => next().reject(new TypeError("Failed to fetch")),
  };
}

/** Let pending promise chains run. setImmediate is left unmocked on purpose. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Every phase a subscriber is told about, in order. */
function watch(status) {
  const seen = [];
  status.subscribe(() => seen.push(status.get()));
  return seen;
}

test("a healthy API is ready, and nothing is claimed before it answers", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  assert.equal(status.get(), "checking");
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
  assert.equal(status.get(), "ready");
  assert.deepEqual(phases, ["ready"]);
  assert.deepEqual(api.requests, ["/health"]);
});

test("the API is asked fresh, never answered from a cache", () => {
  const api = backend();

  createApiStatus().check();

  assert.equal(api.options[0].cache, "no-store");
});

test("an API that says it is paused is offline", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(json(PAUSED));

  assert.equal(await done, "offline");
  assert.equal(status.get(), "offline");
});

test("a suspended host is offline at once, with no retry", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(suspendedPage());

  assert.equal(await done, "offline");
  mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(api.requests, ["/health"]);
});

test("a dead connection is unreachable", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.drop();

  assert.equal(await done, "unreachable");
  assert.equal(status.get(), "unreachable");
});

test("a 200 that is not the health contract is not trusted", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(new Response("<html>Sign in to this Wi-Fi network</html>", { status: 200 }));

  assert.equal(await done, "offline");
});

test("an error status is not trusted, whatever its body says", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(json(HEALTHY, 503));

  assert.equal(await done, "offline");
});

test("the same answer twice is announced once", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  let done = status.check();
  api.answer(json(HEALTHY));
  await done;
  done = status.check();
  api.answer(json(HEALTHY));
  await done;

  assert.deepEqual(phases, ["ready"]);
});

test("subscribers stop hearing changes once they unsubscribe", async () => {
  const api = backend();
  const status = createApiStatus();
  const heard = [];
  const unsubscribe = status.subscribe(() => heard.push(status.get()));

  let done = status.check();
  api.answer(json(PAUSED));
  await done;
  unsubscribe();
  done = status.check();
  api.answer(json(HEALTHY));
  await done;

  assert.deepEqual(heard, ["offline"]);
  assert.equal(status.get(), "ready");
});

test("a slow answer shows as waking, then ready", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  mock.timers.tick(WAKING_AFTER_MS - 1);
  assert.equal(status.get(), "checking");
  mock.timers.tick(1);
  assert.equal(status.get(), "waking");
  mock.timers.tick(28_000);
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
  assert.deepEqual(phases, ["waking", "ready"]);
});

test("a quick answer never turns into waking afterwards", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  api.answer(json(HEALTHY));
  await done;
  mock.timers.tick(WAKING_AFTER_MS * 2);

  assert.equal(status.get(), "ready");
  assert.deepEqual(phases, ["ready"]);
});

test("a proxy that gives up while the host boots is asked again, not believed", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  mock.timers.tick(30_000);
  api.answer(new Response("An error occurred with this application.", { status: 504 }));
  await settle();
  assert.equal(status.get(), "waking");
  assert.equal(api.requests.length, 1);

  mock.timers.tick(RETRY_DELAY_MS);
  await settle();
  assert.equal(api.requests.length, 2);
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
});

test("a host that never comes up is offline once the boot window closes, not before", async () => {
  const api = backend();
  const status = createApiStatus();
  const startedAt = Date.now();
  let final;
  status.check().then((phase) => { final = phase; });

  mock.timers.tick(30_000);
  for (let i = 0; i < 200 && final === undefined; i++) {
    if (api.waiting.length > 0) api.answer(new Response("Bad Gateway", { status: 502 }));
    await settle();
    if (final === undefined) mock.timers.tick(500);
  }

  const waited = Date.now() - startedAt;
  assert.equal(final, "offline");
  assert.ok(waited >= GIVE_UP_AFTER_MS * 0.9, `gave up early, after ${waited} ms`);
  assert.ok(waited <= GIVE_UP_AFTER_MS, `kept waiting too long, ${waited} ms`);
});

test("a request that hangs is abandoned when the boot window closes", async () => {
  const api = backend();
  const status = createApiStatus();
  let final;
  status.check().then((phase) => { final = phase; });

  mock.timers.tick(GIVE_UP_AFTER_MS - 1);
  await settle();
  assert.equal(final, undefined);
  mock.timers.tick(1);
  await settle();

  assert.equal(final, "unreachable");
  assert.equal(api.waiting.length, 0);
});

/** A tracker that has already heard a healthy answer. */
async function readyStatus(api) {
  const status = createApiStatus();
  const done = status.check();
  api.answer(json(HEALTHY));
  await done;
  return status;
}

test("overlapping checks share one request", async () => {
  const api = backend();
  const status = createApiStatus();

  const first = status.check();
  const second = status.check();
  assert.deepEqual(api.requests, ["/health"]);
  api.answer(json(HEALTHY));

  assert.deepEqual(await Promise.all([first, second]), ["ready", "ready"]);
});

test("a failed request prompts a fresh look, which can take the app offline", async () => {
  const api = backend();
  const status = await readyStatus(api);

  status.noteFailure();
  assert.deepEqual(api.requests, ["/health", "/health"]);
  api.answer(suspendedPage());
  await settle();

  assert.equal(status.get(), "offline");
});

test("recent contact needs no fresh look; a long silence does", async () => {
  const api = backend();
  const status = await readyStatus(api);

  mock.timers.tick(STALE_AFTER_MS - 1);
  status.checkIfStale();
  assert.deepEqual(api.requests, ["/health"]);

  mock.timers.tick(1);
  status.checkIfStale();
  assert.deepEqual(api.requests, ["/health", "/health"]);
});

test("a request that worked counts as contact", async () => {
  const api = backend();
  const status = await readyStatus(api);

  mock.timers.tick(STALE_AFTER_MS - 1);
  status.noteSuccess();
  mock.timers.tick(STALE_AFTER_MS - 1);
  status.checkIfStale();

  assert.deepEqual(api.requests, ["/health"]);
});

// What the main view should be, for each phase the tracker can report.
const VIEWS = [
  // phase,        saved chat on screen?, view
  ["checking",    false, "loading"],
  ["checking",    true,  "loading"],
  ["ready",       false, "live"],
  ["ready",       true,  "live"],
  ["waking",      false, "live"],
  ["waking",      true,  "live"],
  ["offline",     false, "notice"],
  ["offline",     true,  "readonly"],
  ["unreachable", false, "notice"],
  ["unreachable", true,  "readonly"],
];

for (const [phase, hasMessages, view] of VIEWS) {
  test(`${phase}${hasMessages ? " with a saved chat on screen" : ""} shows the ${view} view`, () => {
    assert.equal(viewFor(phase, hasMessages), view);
  });
}
