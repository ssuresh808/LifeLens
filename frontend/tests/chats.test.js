import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createChatStore } from "../src/chats.js";
import { createStorage } from "../src/storage.js";
import { fakeLocalStorage } from "./helpers.js";

beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: 5000 }); });
afterEach(() => { mock.timers.reset(); });

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** A sendChat the test answers by hand: every call waits until resolved or
 * rejected. It honours the abort signal the way the real client does. */
function fakeSendChat() {
  const calls = [];
  const sendChat = (turn, opts = {}) => new Promise((resolve, reject) => {
    // Copy what was asked, as the wire would: the store may change its arrays later.
    const call = { turn: { ...turn, messages: [...turn.messages] }, signal: opts.signal, resolve, reject };
    calls.push(call);
    opts.signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")));
  });
  return { sendChat, calls };
}

function setup({ quota } = {}) {
  const ls = fakeLocalStorage({ quota });
  const storage = createStorage({ backend: ls, events: new EventTarget() });
  const api = fakeSendChat();
  let n = 0;
  const store = createChatStore({ sendChat: api.sendChat, storage, newId: () => `c${++n}` });
  return { store, storage, ls, ...api };
}

const answer = (message) => ({ message });
const saved = (storage, id) => storage.listChats().find((c) => c.id === id);
const PHOTO = { base64: "B".repeat(300), mediaType: "image/jpeg", thumb: "data:image/jpeg;base64,TTT" };

// ---- The snapshot ----

test("a new store has a fresh, empty chat open in each tab and nothing pending", () => {
  const { store } = setup();
  const s = store.getSnapshot();
  assert.deepEqual(s.open.cook, { id: "c1", tab: "cook", title: "", messages: [] });
  assert.deepEqual(s.open.ask, { id: "c2", tab: "ask", title: "", messages: [] });
  assert.deepEqual(s.pending, {});
  assert.deepEqual(s.errors, {});
  assert.equal(s.saveFailed, false);
});

test("the snapshot is the same object until something changes, and listeners hear each change", async () => {
  const { store, calls } = setup();
  let heard = 0;
  const off = store.subscribe(() => heard++);
  const first = store.getSnapshot();
  assert.equal(store.getSnapshot(), first);

  store.send("ask", { text: "hi" });
  assert.notEqual(store.getSnapshot(), first);
  assert.ok(heard >= 1);

  const mid = store.getSnapshot();
  const beforeReply = heard;
  calls[0].resolve(answer("hello"));
  await settle();
  assert.notEqual(store.getSnapshot(), mid);
  assert.ok(heard > beforeReply);

  off();
  const after = heard;
  store.startNew("ask");
  assert.equal(heard, after);
});

test("a call that changes nothing leaves the snapshot and the listeners alone", () => {
  const { store } = setup();
  let heard = 0;
  store.subscribe(() => heard++);
  const before = store.getSnapshot();

  store.send("ask", { text: "   " });
  store.retry("ask", { webSearch: false });
  store.cancel("no-such-chat");
  store.removeChat("no-such-chat");

  assert.equal(store.getSnapshot(), before);
  assert.equal(heard, 0);
});

// ---- Sending ----

test("send adds the message, saves it, asks, then adds and saves the reply", async () => {
  const { store, storage, calls } = setup();

  store.send("ask", { text: "  what is this?  ", webSearch: true });

  let s = store.getSnapshot();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].turn.tab, "ask");
  assert.equal(calls[0].turn.webSearch, true);
  assert.deepEqual(calls[0].turn.messages, [{ role: "user", text: "what is this?" }]);
  assert.deepEqual(s.pending, { c2: { startedAt: 5000 } });
  assert.equal(s.open.ask.title, "what is this?");
  assert.equal(saved(storage, "c2").messages.length, 1, "the question is saved before the answer arrives");

  calls[0].resolve(answer("A kettle."));
  await settle();

  s = store.getSnapshot();
  assert.deepEqual(s.pending, {});
  assert.deepEqual(s.open.ask.messages.at(-1), { role: "assistant", reply: { message: "A kettle." } });
  assert.equal(saved(storage, "c2").messages.length, 2);
  assert.equal(s.saveFailed, false);
});

test("send does nothing while that chat already has a request in flight", () => {
  const { store, calls } = setup();
  store.send("ask", { text: "one" });
  store.send("ask", { text: "two" });
  assert.equal(calls.length, 1);
  assert.equal(store.getSnapshot().open.ask.messages.length, 1);
});

test("send does nothing when there is nothing to send", () => {
  const { store, calls } = setup();
  store.send("ask", { text: "" });
  store.send("ask", {});
  store.send("ask", { text: "  \n" });
  assert.equal(calls.length, 0);
  assert.deepEqual(store.getSnapshot().pending, {});
});

test("a photo alone is something to send, and a chat can be titled from it", () => {
  const { store, calls } = setup();
  store.send("ask", { text: "", image: PHOTO });
  assert.equal(calls.length, 1);
  assert.equal(store.getSnapshot().open.ask.title, "📷 photo");
});

test("the open chat keeps the full photo while storage keeps only the thumbnail", () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "look", image: PHOTO });

  assert.equal(store.getSnapshot().open.ask.messages[0].image.base64, PHOTO.base64);
  assert.equal(calls[0].turn.messages[0].image.base64, PHOTO.base64);
  assert.deepEqual(saved(storage, "c2").messages[0].image, { thumb: PHOTO.thumb, mediaType: "image/jpeg" });
});

test("the two tabs have conversations of their own, in flight at once", async () => {
  const { store, calls } = setup();
  store.send("cook", { text: "eggs" });
  store.send("ask", { text: "tax" });
  assert.equal(calls.length, 2);

  calls[1].resolve(answer("ask answer"));
  await settle();

  const s = store.getSnapshot();
  assert.equal(s.open.ask.messages.length, 2);
  assert.equal(s.open.cook.messages.length, 1);
  assert.deepEqual(Object.keys(s.pending), ["c1"]);
});

// ---- Bug: a reply landing in the wrong chat ----

test("a reply to a chat the user has left goes to that chat, not the one on screen", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "first question" });
  store.startNew("ask");
  const fresh = store.getSnapshot().open.ask;
  assert.equal(fresh.id, "c3");

  calls[0].resolve(answer("first answer"));
  await settle();

  const s = store.getSnapshot();
  assert.equal(s.open.ask.id, "c3");
  assert.deepEqual(s.open.ask.messages, [], "the new chat is untouched");
  assert.deepEqual(saved(storage, "c2").messages.map((m) => m.role), ["user", "assistant"]);
  assert.deepEqual(s.pending, {});
});

test("opening another chat while Berry is thinking does not let the reply overwrite it", async () => {
  const { store, storage, calls } = setup();
  storage.saveChat({ id: "other", tab: "ask", title: "Other", messages: [{ role: "user", text: "old" }] });
  store.send("ask", { text: "question" });

  store.openChat(storage.listChats().find((c) => c.id === "other"));
  calls[0].resolve(answer("answer"));
  await settle();

  const s = store.getSnapshot();
  assert.equal(s.open.ask.id, "other");
  assert.deepEqual(s.open.ask.messages, [{ role: "user", text: "old" }]);
  assert.equal(saved(storage, "c2").messages.at(-1).role, "assistant");
});

test("coming back to a chat that is still thinking shows it pending, and a second send is refused", () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "question", image: PHOTO });
  store.startNew("ask");

  store.openChat(storage.listChats().find((c) => c.id === "c2"));

  const s = store.getSnapshot();
  assert.equal(s.open.ask.id, "c2");
  assert.ok(s.pending.c2);
  assert.equal(s.open.ask.messages[0].image.base64, PHOTO.base64, "the session's own copy keeps the full photo");
  store.send("ask", { text: "again" });
  assert.equal(calls.length, 1);
});

test("two chats in flight at once each get their own reply", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "A?" });
  store.startNew("ask");
  store.send("ask", { text: "B?" });
  assert.equal(calls.length, 2);

  calls[1].resolve(answer("B!"));
  calls[0].resolve(answer("A!"));
  await settle();

  assert.equal(saved(storage, "c2").messages.at(-1).reply.message, "A!");
  assert.equal(saved(storage, "c3").messages.at(-1).reply.message, "B!");
  assert.equal(store.getSnapshot().open.ask.messages.at(-1).reply.message, "B!");
});

test("opening the chat that is already open keeps the session's copy", () => {
  const { store, storage } = setup();
  store.send("ask", { text: "look", image: PHOTO });
  store.openChat(storage.listChats()[0]);
  assert.equal(store.getSnapshot().open.ask.messages[0].image.base64, PHOTO.base64);
});

test("openChat puts the chat in its own tab and leaves the other tab alone", () => {
  const { store, storage } = setup();
  storage.saveChat({ id: "k", tab: "cook", title: "K", messages: [{ role: "user", text: "eggs" }] });
  const before = store.getSnapshot().open.ask;
  store.openChat(storage.listChats()[0]);
  assert.equal(store.getSnapshot().open.cook.id, "k");
  assert.equal(store.getSnapshot().open.ask, before);
});

// ---- Bug: deleting or clearing ----

test("removing the open chat gives its tab a fresh one and deletes it from storage", () => {
  const { store, storage } = setup();
  store.send("ask", { text: "question" });
  store.removeChat("c2");

  const s = store.getSnapshot();
  assert.equal(s.open.ask.id, "c3");
  assert.deepEqual(s.open.ask.messages, []);
  assert.equal(saved(storage, "c2"), undefined);
});

test("removing a chat that is not open leaves what is open alone", () => {
  const { store, storage } = setup();
  storage.saveChat({ id: "x", tab: "ask", title: "X", messages: [{ role: "user", text: "q" }] });
  const before = store.getSnapshot().open;
  store.removeChat("x");
  assert.equal(saved(storage, "x"), undefined);
  assert.equal(store.getSnapshot().open, before);
});

test("a chat removed while its request is in flight does not come back with the reply", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "question" });
  store.removeChat("c2");
  assert.equal(calls[0].signal.aborted, true);

  calls[0].resolve(answer("too late")); // even a reply that slips through
  await settle();

  assert.equal(saved(storage, "c2"), undefined);
  assert.deepEqual(store.getSnapshot().pending, {});
  assert.deepEqual(store.getSnapshot().open.ask.messages, []);
});

test("a chat removed after the user left it is not resurrected either", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "question" });
  store.startNew("ask");
  store.removeChat("c2");

  calls[0].resolve(answer("too late"));
  await settle();

  assert.equal(saved(storage, "c2"), undefined);
  assert.equal(store.getSnapshot().open.ask.id, "c3");
});

test("clearAll gives both tabs fresh chats, empties storage, and drops requests in flight", async () => {
  const { store, storage, calls } = setup();
  store.send("cook", { text: "eggs" });
  store.send("ask", { text: "tax" });

  store.clearAll();
  calls[0].resolve(answer("late"));
  calls[1].resolve(answer("late"));
  await settle();

  const s = store.getSnapshot();
  assert.deepEqual(storage.listChats(), []);
  assert.deepEqual([s.open.cook.messages, s.open.ask.messages], [[], []]);
  assert.notEqual(s.open.cook.id, "c1");
  assert.notEqual(s.open.ask.id, "c2");
  assert.deepEqual(s.pending, {});
  assert.ok(calls.every((c) => c.signal.aborted));
});

// ---- Cancel, failure, retry ----

test("cancel aborts the request and keeps the user's message without an error", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "question" });

  store.cancel("c2");
  await settle();

  const s = store.getSnapshot();
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(s.pending, {});
  assert.deepEqual(s.errors, {});
  assert.deepEqual(s.open.ask.messages, [{ role: "user", text: "question" }]);
  assert.equal(saved(storage, "c2").messages.length, 1);
});

test("an answer that arrives after a cancel is ignored", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });
  store.cancel("c2");

  calls[0].resolve(answer("late"));
  await settle();

  assert.equal(store.getSnapshot().open.ask.messages.length, 1);
});

test("after a cancel the chat can be asked again", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });
  store.cancel("c2");
  store.send("ask", { text: "second try" });
  assert.equal(calls.length, 2);
  calls[1].resolve(answer("ok"));
  await settle();
  assert.deepEqual(store.getSnapshot().open.ask.messages.map((m) => m.role), ["user", "user", "assistant"]);
});

test("a failed request records the error against its chat and keeps the message", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });

  calls[0].reject(new Error("Couldn't reach LifeLens."));
  await settle();

  const s = store.getSnapshot();
  assert.deepEqual(s.errors, { c2: "Couldn't reach LifeLens." });
  assert.deepEqual(s.pending, {});
  assert.equal(s.open.ask.messages.length, 1);
});

test("an error with no message still says something", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });
  calls[0].reject(new Error(""));
  await settle();
  assert.ok(store.getSnapshot().errors.c2.length > 0);
});

test("an error belongs to the chat that failed, not the one now on screen", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });
  store.startNew("ask");

  calls[0].reject(new Error("boom"));
  await settle();

  assert.deepEqual(store.getSnapshot().errors, { c2: "boom" });
  assert.equal(store.getSnapshot().open.ask.id, "c3");
});

test("the next send clears the error", async () => {
  const { store, calls } = setup();
  store.send("ask", { text: "question" });
  calls[0].reject(new Error("boom"));
  await settle();

  store.send("ask", { text: "again" });

  assert.deepEqual(store.getSnapshot().errors, {});
});

test("retry asks again about the same messages, adds no new user message, and clears the error", async () => {
  const { store, storage, calls } = setup();
  store.send("ask", { text: "question" });
  calls[0].reject(new Error("boom"));
  await settle();

  store.retry("ask", { webSearch: true });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].turn.messages, [{ role: "user", text: "question" }]);
  assert.equal(calls[1].turn.webSearch, true);
  assert.deepEqual(store.getSnapshot().errors, {});
  assert.ok(store.getSnapshot().pending.c2);

  calls[1].resolve(answer("fine"));
  await settle();
  assert.deepEqual(store.getSnapshot().open.ask.messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(saved(storage, "c2").messages.length, 2);
});

test("retry does nothing while a request is in flight or when the chat has no unanswered question", async () => {
  const { store, calls } = setup();
  store.retry("ask", { webSearch: false });
  assert.equal(calls.length, 0);

  store.send("ask", { text: "question" });
  store.retry("ask", { webSearch: false });
  assert.equal(calls.length, 1);

  calls[0].resolve(answer("done"));
  await settle();
  store.retry("ask", { webSearch: false });
  assert.equal(calls.length, 1, "the last message is Berry's, so there is nothing to re-ask");
});

// ---- Context ----

const PREFS = "[Meal preferences selected in the app: cooking for two]";

test("the app context goes with the first message and is not resent while it stays the same", async () => {
  const { store, calls } = setup();
  store.send("cook", { text: "eggs", context: PREFS });
  assert.equal(calls[0].turn.context, PREFS);
  calls[0].resolve(answer("ok"));
  await settle();

  store.send("cook", { text: "and rice", context: PREFS });
  assert.equal(calls[1].turn.context, "");
  calls[1].resolve(answer("ok"));
  await settle();

  const other = "[Meal preferences selected in the app: a quick meal]";
  store.send("cook", { text: "more", context: other });
  assert.equal(calls[2].turn.context, other);
});

test("context is tracked per chat", async () => {
  const { store, calls } = setup();
  store.send("cook", { text: "eggs", context: PREFS });
  calls[0].resolve(answer("ok"));
  await settle();

  store.startNew("cook");
  store.send("cook", { text: "pasta", context: PREFS });

  assert.equal(calls[1].turn.context, PREFS);
});

test("a context that never got an answer is sent again, and retry carries it", async () => {
  const { store, calls } = setup();
  store.send("cook", { text: "eggs", context: PREFS });
  calls[0].reject(new Error("boom"));
  await settle();

  store.retry("cook", { webSearch: false });
  assert.equal(calls[1].turn.context, PREFS);
  calls[1].reject(new Error("boom"));
  await settle();

  store.send("cook", { text: "eggs again", context: PREFS });
  assert.equal(calls[2].turn.context, PREFS);
});

test("sending only a context that was already sent is nothing to send", async () => {
  const { store, calls } = setup();
  store.send("cook", { text: "eggs", context: PREFS });
  calls[0].resolve(answer("ok"));
  await settle();

  store.send("cook", { text: "", context: PREFS });

  assert.equal(calls.length, 1);
});

test("a context alone is enough to send the first time", () => {
  const { store, calls } = setup();
  store.send("cook", { text: "", context: PREFS });
  assert.equal(calls.length, 1);
});

// ---- Saving that does not fit ----

test("when a save does not fit on the device, saveFailed says so and the chat still works", async () => {
  const { store, calls } = setup({ quota: 150 });

  store.send("ask", { text: "x".repeat(400) });
  assert.equal(store.getSnapshot().saveFailed, true);

  calls[0].resolve(answer("still answered"));
  await settle();
  assert.equal(store.getSnapshot().open.ask.messages.length, 2);
});

test("saveFailed clears when a later save succeeds", async () => {
  const { store, ls, calls } = setup({ quota: 150 });
  store.send("ask", { text: "x".repeat(400) });
  assert.equal(store.getSnapshot().saveFailed, true);
  calls[0].resolve(answer("ok"));
  await settle();

  store.startNew("ask");
  ls.map.clear();
  store.send("ask", { text: "short" });

  assert.equal(store.getSnapshot().saveFailed, false);
});
