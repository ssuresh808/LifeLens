import { test } from "node:test";
import assert from "node:assert/strict";
import { createScanStore } from "../src/scans.js";

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** A scanImage the test answers by hand, honouring the abort signal like the real client. */
function setup() {
  const calls = [];
  const scanImage = (scan, opts = {}) => new Promise((resolve, reject) => {
    const call = { scan: { ...scan }, signal: opts.signal, resolve, reject };
    calls.push(call);
    opts.signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")));
  });
  return { store: createScanStore({ scanImage }), calls };
}

const photo = (name) => ({ base64: name, mediaType: "image/jpeg", thumb: `thumb-${name}`, dataUrl: `data:${name}` });
const RESULT = { category: "Bill", title: "Water bill", confidence: "high", summary: "Due Friday." };

test("a new store starts empty, in Anything mode", () => {
  const { store } = setup();
  assert.deepEqual(store.getSnapshot(), {
    mode: "auto", image: null, note: "", webSearch: false, busy: false, result: null, error: "",
  });
});

test("the snapshot is the same object until something changes, and listeners hear each change", () => {
  const { store } = setup();
  let heard = 0;
  const off = store.subscribe(() => heard++);
  const first = store.getSnapshot();
  assert.equal(store.getSnapshot(), first);

  store.setNote("hello");
  assert.notEqual(store.getSnapshot(), first);
  assert.equal(heard, 1);

  store.setNote("hello"); // no change
  assert.equal(heard, 1);

  off();
  store.setMode("document");
  assert.equal(heard, 1);
});

test("setters keep what they are given", () => {
  const { store } = setup();
  store.setMode("fixit");
  store.setNote("what is this?");
  store.setWebSearch(true);
  store.setImage(photo("A"));
  const s = store.getSnapshot();
  assert.deepEqual([s.mode, s.note, s.webSearch, s.image.base64], ["fixit", "what is this?", true, "A"]);
});

test("scan sends the image, mode, trimmed note and web search, then shows the result", async () => {
  const { store, calls } = setup();
  store.setMode("document");
  store.setImage(photo("A"));
  store.setNote("  when is it due?  ");
  store.setWebSearch(true);

  store.scan();

  assert.equal(store.getSnapshot().busy, true);
  assert.deepEqual(calls[0].scan, {
    mode: "document", mediaType: "image/jpeg", base64: "A", note: "when is it due?", webSearch: true,
  });

  calls[0].resolve({ ...RESULT });
  await settle();

  const s = store.getSnapshot();
  assert.equal(s.busy, false);
  assert.equal(s.error, "");
  assert.deepEqual(s.result, { ...RESULT, sources: [] });
});

test("a result without a sources list gets an empty one, and a real list is kept", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  calls[0].resolve({ ...RESULT, sources: "nope" });
  await settle();
  assert.deepEqual(store.getSnapshot().result.sources, []);

  store.scan();
  calls[1].resolve({ ...RESULT, sources: [{ title: "T", url: "https://x.example" }] });
  await settle();
  assert.equal(store.getSnapshot().result.sources.length, 1);
});

test("scan does nothing without an image, or while a scan is already running", () => {
  const { store, calls } = setup();
  store.scan();
  assert.equal(calls.length, 0);

  store.setImage(photo("A"));
  store.scan();
  store.scan();
  assert.equal(calls.length, 1);
});

test("a failed scan shows its message and can be run again", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  calls[0].reject(new Error("Couldn't reach LifeLens."));
  await settle();

  let s = store.getSnapshot();
  assert.equal(s.error, "Couldn't reach LifeLens.");
  assert.equal(s.busy, false);
  assert.equal(s.result, null);

  store.scan();
  assert.equal(store.getSnapshot().error, "", "starting again clears the error");
  calls[1].resolve({ ...RESULT });
  await settle();
  assert.equal(store.getSnapshot().result.title, "Water bill");
});

test("a failure with no message still says something", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  calls[0].reject(new Error(""));
  await settle();
  assert.ok(store.getSnapshot().error.length > 0);
});

// ---- Bug: a result under the wrong photo ----

test("a new image while a scan runs cancels it, and the old result never appears under the new photo", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();

  store.setImage(photo("B"));
  calls[0].resolve({ ...RESULT, title: "About A" }); // arrives anyway
  await settle();

  const s = store.getSnapshot();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(s.image.base64, "B");
  assert.equal(s.result, null);
  assert.equal(s.busy, false);
  assert.equal(s.error, "");
});

test("a failure of the cancelled scan does not show under the new photo", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  store.setImage(photo("B"));
  calls[0].reject(new Error("boom"));
  await settle();
  assert.equal(store.getSnapshot().error, "");
});

test("only the newest scan's result is shown when two are started in a row", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  store.setImage(photo("B"));
  store.scan();
  assert.equal(calls.length, 2);

  calls[1].resolve({ ...RESULT, title: "About B" });
  calls[0].resolve({ ...RESULT, title: "About A" });
  await settle();

  assert.equal(store.getSnapshot().result.title, "About B");
});

test("changing the mode while a scan runs cancels it", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();

  store.setMode("nutrition");
  calls[0].resolve({ ...RESULT });
  await settle();

  const s = store.getSnapshot();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(s.busy, false);
  assert.equal(s.result, null);
  assert.equal(s.mode, "nutrition");
});

test("setting the mode it already has does not cancel the scan", () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  store.setMode("auto");
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(store.getSnapshot().busy, true);
});

test("a note or web search change during a scan leaves it running", () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  store.setNote("more");
  store.setWebSearch(true);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(store.getSnapshot().busy, true);
});

test("a new image clears an earlier result and error", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  calls[0].resolve({ ...RESULT });
  await settle();
  assert.ok(store.getSnapshot().result);

  store.setImage(photo("B"));
  assert.equal(store.getSnapshot().result, null);

  store.scan();
  calls[1].reject(new Error("boom"));
  await settle();
  store.setImage(photo("C"));
  assert.equal(store.getSnapshot().error, "");
});

test("a new scan clears the previous result so it cannot sit beside a different request", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();
  calls[0].resolve({ ...RESULT });
  await settle();

  store.setMode("translate");
  store.scan();

  assert.equal(store.getSnapshot().result, null);
});

// ---- Cancel and reset ----

test("cancel stops the scan without an error", async () => {
  const { store, calls } = setup();
  store.setImage(photo("A"));
  store.scan();

  store.cancel();
  await settle();

  const s = store.getSnapshot();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(s.busy, false);
  assert.equal(s.error, "");
  assert.equal(s.image.base64, "A", "the photo stays so the scan can be run again");
});

test("cancel with nothing running changes nothing", () => {
  const { store } = setup();
  const before = store.getSnapshot();
  store.cancel();
  assert.equal(store.getSnapshot(), before);
});

test("reset cancels a running scan and clears the photo, note, result and error but keeps the settings", async () => {
  const { store, calls } = setup();
  store.setMode("fixit");
  store.setWebSearch(true);
  store.setImage(photo("A"));
  store.setNote("hm");
  store.scan();

  store.reset();
  calls[0].resolve({ ...RESULT });
  await settle();

  assert.deepEqual(store.getSnapshot(), {
    mode: "fixit", image: null, note: "", webSearch: true, busy: false, result: null, error: "",
  });
  assert.equal(calls[0].signal.aborted, true);
});
