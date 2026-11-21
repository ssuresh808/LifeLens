import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  GIVE_UP_AFTER_MS, RETRY_DELAY_MS, STALE_AFTER_MS, WAKING_AFTER_MS, createApiStatus, viewFor,
} from "../src/status.js";
import {
  HEALTHY, PAUSED, errorPage, json, suspendedHeaderOnly, suspendedPage, suspendedPageOnly,
} from "./helpers.js";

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
        const at = waiting.indexOf(entry);
        if (at !== -1) waiting.splice(at, 1);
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
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** Every phase a subscriber is told about, in order. */
function watch(status) {
  const seen = [];
  status.subscribe(() => seen.push(status.get()));
  return seen;
}

/** A tracker that has already heard a healthy answer. */
async function readyStatus(api) {
  const status = createApiStatus();
  const done = status.check();
  api.answer(json(HEALTHY));
  await done;
  return status;
}

// ---- The API's own word, and the host's ----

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

// A host may hand a browser-like request its own "starting up" page; asking
// for JSON says this is an API client that would rather wait for the answer.
test("the question is asked as an API client, for JSON", () => {
  const api = backend();

  createApiStatus().check();

  assert.equal(new Headers(api.options[0].headers).get("accept"), "application/json");
});

test("an API that says it is paused is offline", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(json(PAUSED));

  assert.equal(await done, "offline");
  assert.equal(status.get(), "offline");
});

test("a suspended host is offline at once, and is not asked again", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  api.answer(suspendedPage());

  assert.equal(await done, "offline");
  mock.timers.tick(GIVE_UP_AFTER_MS);
  await settle();
  assert.deepEqual(api.requests, ["/health"]);
  assert.deepEqual(phases, ["offline"]);
});

for (const delay of [1600, 3500, 20_000]) {
  test(`a suspended host is offline even when its answer takes ${delay} ms to arrive`, async () => {
    const api = backend();
    const status = createApiStatus();

    const done = status.check();
    mock.timers.tick(delay);
    api.answer(suspendedPage());

    assert.equal(await done, "offline");
    mock.timers.tick(GIVE_UP_AFTER_MS);
    await settle();
    assert.equal(status.get(), "offline");
    assert.deepEqual(api.requests, ["/health"]);
  });
}

test("the host's routing header alone marks a suspension", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(suspendedHeaderOnly());

  assert.equal(await done, "offline");
  assert.deepEqual(api.requests, ["/health"]);
});

test("the suspension page alone marks it, should a proxy drop the header", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  api.answer(suspendedPageOnly());

  assert.equal(await done, "offline");
  assert.deepEqual(api.requests, ["/health"]);
});

// ---- Answers that are neither: the host may still be starting ----

test("an error page that is not a suspension shows as waking at once, and is asked again", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  api.answer(errorPage(502));
  await settle();
  assert.equal(status.get(), "waking");
  assert.equal(api.requests.length, 1);

  mock.timers.tick(RETRY_DELAY_MS);
  await settle();
  assert.equal(api.requests.length, 2);
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
  assert.deepEqual(phases, ["waking", "ready"]);
});

test("a 200 that is not the health contract is not ready", async () => {
  const api = backend();
  const status = createApiStatus();

  status.check();
  api.answer(new Response("<html>Your service is starting up</html>", { status: 200 }));
  await settle();

  assert.equal(status.get(), "waking");
});

test("an error status is not ready, whatever its body says", async () => {
  const api = backend();
  const status = createApiStatus();

  status.check();
  api.answer(json(HEALTHY, 503));
  await settle();

  assert.equal(status.get(), "waking");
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
  mock.timers.tick(45_000);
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

test("a proxy that gives up on a booting host is asked again, not believed", async () => {
  const api = backend();
  const status = createApiStatus();

  const done = status.check();
  mock.timers.tick(120_000);
  api.answer(errorPage(502));
  await settle();
  assert.equal(status.get(), "waking");
  assert.equal(api.requests.length, 1);

  mock.timers.tick(RETRY_DELAY_MS);
  await settle();
  assert.equal(api.requests.length, 2);
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
});

test("a host that never comes up is offline once the window closes, not before", async () => {
  const api = backend();
  const status = createApiStatus();
  const startedAt = Date.now();
  let final;
  status.check().then((phase) => { final = phase; });

  for (let i = 0; i < 1000 && final === undefined; i++) {
    if (api.waiting.length > 0) api.answer(errorPage(502));
    await settle();
    if (final === undefined) mock.timers.tick(500);
  }

  const waited = Date.now() - startedAt;
  assert.equal(final, "offline");
  assert.ok(waited >= GIVE_UP_AFTER_MS * 0.9, `gave up early, after ${waited} ms`);
  assert.ok(waited <= GIVE_UP_AFTER_MS, `kept waiting too long, ${waited} ms`);
  const asked = api.requests.length;
  mock.timers.tick(GIVE_UP_AFTER_MS);
  await settle();
  assert.equal(api.requests.length, asked, "kept asking after giving up");
});

// ---- No answer at all ----

test("a dead connection shows as unreachable at once, and is retried quietly", async () => {
  const api = backend();
  const status = createApiStatus();
  const phases = watch(status);

  const done = status.check();
  api.drop();
  await settle();
  assert.equal(status.get(), "unreachable");

  mock.timers.tick(RETRY_DELAY_MS);
  await settle();
  assert.equal(api.requests.length, 2);
  api.answer(json(HEALTHY));

  assert.equal(await done, "ready");
  assert.deepEqual(phases, ["unreachable", "ready"]);
});

test("a retry that connects but is kept waiting shows as waking", async () => {
  const api = backend();
  const status = createApiStatus();

  status.check();
  api.drop();
  await settle();
  mock.timers.tick(RETRY_DELAY_MS);
  await settle();
  assert.equal(status.get(), "unreachable");
  mock.timers.tick(WAKING_AFTER_MS);

  assert.equal(status.get(), "waking");
});

test("a connection that never comes back is unreachable when the window closes, and the asking stops", async () => {
  const api = backend();
  const status = createApiStatus();
  let final;
  status.check().then((phase) => { final = phase; });

  for (let i = 0; i < 1000 && final === undefined; i++) {
    if (api.waiting.length > 0) api.drop();
    await settle();
    if (final === undefined) mock.timers.tick(500);
  }

  assert.equal(final, "unreachable");
  const asked = api.requests.length;
  mock.timers.tick(GIVE_UP_AFTER_MS);
  await settle();
  assert.equal(api.requests.length, asked, "kept asking after giving up");
});

test("a request that hangs is abandoned when the window closes", async () => {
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

// ---- What the rest of the app tells the tracker ----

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

  const verdict = status.noteFailure();
  assert.deepEqual(api.requests, ["/health", "/health"]);
  api.answer(suspendedPage());

  assert.equal(await verdict, "offline");
  assert.equal(status.get(), "offline");
});

test("a request that worked makes the app ready at once", async () => {
  const api = backend();
  const status = createApiStatus();
  const done = status.check();
  api.answer(suspendedPage());
  await done;

  status.noteSuccess();

  assert.equal(status.get(), "ready");
});

test("a failed check does not overrule a request that worked while it was out", async () => {
  const api = backend();
  const status = await readyStatus(api);

  const verdict = status.noteFailure();
  status.noteSuccess();
  api.drop();

  assert.equal(await verdict, "ready");
  mock.timers.tick(RETRY_DELAY_MS * 3);
  await settle();
  assert.equal(status.get(), "ready");
  assert.deepEqual(api.requests, ["/health", "/health"]);
});

test("a suspension that arrives after the request that worked is believed", async () => {
  const api = backend();
  const status = await readyStatus(api);

  status.noteSuccess();
  const verdict = status.noteFailure();
  api.answer(suspendedPage());

  assert.equal(await verdict, "offline");
});

test("the waking banner is not raised over a request that has already worked", async () => {
  const api = backend();
  const status = await readyStatus(api);
  const phases = watch(status);

  status.noteFailure();
  status.noteSuccess();
  mock.timers.tick(WAKING_AFTER_MS * 2);

  assert.equal(status.get(), "ready");
  assert.deepEqual(phases, []);
});

test("once a request works, a check that was retrying stands down", async () => {
  const api = backend();
  const status = createApiStatus();
  const done = status.check();
  api.drop();
  await settle();
  assert.equal(status.get(), "unreachable");

  status.noteSuccess();
  mock.timers.tick(RETRY_DELAY_MS);

  assert.equal(await done, "ready");
  assert.deepEqual(api.requests, ["/health"]);
});

test("recent contact needs no fresh look; a long silence does", async () => {
  const api = backend();
  const status = await readyStatus(api);

  mock.timers.tick(STALE_AFTER_MS - 1);
  status.checkIfUnsure();
  assert.deepEqual(api.requests, ["/health"]);

  mock.timers.tick(1);
  status.checkIfUnsure();
  assert.deepEqual(api.requests, ["/health", "/health"]);
});

test("a request that worked counts as contact", async () => {
  const api = backend();
  const status = await readyStatus(api);

  mock.timers.tick(STALE_AFTER_MS - 1);
  status.noteSuccess();
  mock.timers.tick(STALE_AFTER_MS - 1);
  status.checkIfUnsure();

  assert.deepEqual(api.requests, ["/health"]);
});

test("an app that is not ready is worth another look, however lately it was heard from", async () => {
  const api = backend();
  const status = await readyStatus(api);
  const verdict = status.noteFailure();
  api.answer(suspendedPage());
  await verdict;

  status.checkIfUnsure();

  assert.deepEqual(api.requests, ["/health", "/health", "/health"]);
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

// ---- What the main view should be, for each phase the tracker can report ----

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
