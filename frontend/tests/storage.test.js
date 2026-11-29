import { test } from "node:test";
import assert from "node:assert/strict";
import { CHATS_KEY, LEGACY_CHATS_KEY, createStorage, newChat, titleFrom } from "../src/storage.js";
import { fakeLocalStorage, storageEvent } from "./helpers.js";

/** A storage over a fake localStorage, a fake clock that ticks once per call, and a fake window. */
function setup({ quota } = {}) {
  const ls = fakeLocalStorage({ quota });
  const events = new EventTarget();
  let clock = 1000;
  const storage = createStorage({ backend: ls, events, now: () => (clock += 1) });
  return { ls, events, storage };
}

const PHOTO = { base64: "B".repeat(2000), mediaType: "image/jpeg", thumb: "data:image/jpeg;base64,TTTT" };
const chatOf = (id, messages, tab = "ask") => ({ id, tab, title: `chat ${id}`, messages });
const say = (text, extra = {}) => ({ role: "user", text, ...extra });
const reply = (message) => ({ role: "assistant", reply: { message } });
const ids = (list) => list.map((c) => c.id);

// ---- What callers already rely on ----

test("settings default, merge, and persist", () => {
  const { storage } = setup();
  assert.deepEqual(storage.getSettings(), { theme: "auto", webSearchDefault: false, tipsOnStart: true });
  assert.equal(storage.saveSettings({ theme: "dark" }).theme, "dark");
  assert.deepEqual(storage.getSettings(), { theme: "dark", webSearchDefault: false, tipsOnStart: true });
});

test("settings survive a corrupt value", () => {
  const { ls, storage } = setup();
  ls.setItem("lifelens.settings.v1", "{nope");
  assert.equal(storage.getSettings().theme, "auto");
});

test("newChat and titleFrom behave as before", () => {
  const a = newChat("cook");
  const b = newChat("cook");
  assert.notEqual(a.id, b.id);
  assert.deepEqual({ ...a, id: "" }, { id: "", tab: "cook", title: "", messages: [] });
  assert.equal(titleFrom("  hello   world "), "hello world");
  assert.equal(titleFrom(""), "New chat");
  assert.equal(titleFrom("x".repeat(40)), `${"x".repeat(31)}…`);
});

test("saved chats come back newest first, stamped with the time of saving", () => {
  const { storage } = setup();
  assert.equal(storage.saveChat(chatOf("a", [say("one")])), true);
  assert.equal(storage.saveChat(chatOf("b", [say("two")])), true);
  assert.equal(storage.saveChat(chatOf("a", [say("one"), reply("hi")])), true);

  const list = storage.listChats();
  assert.deepEqual(ids(list), ["a", "b"]);
  assert.equal(list[0].messages.length, 2);
  assert.ok(list[0].updatedAt > list[1].updatedAt);
});

test("deleteChat and clearChats remove chats", () => {
  const { storage } = setup();
  storage.saveChat(chatOf("a", [say("one")]));
  storage.saveChat(chatOf("b", [say("two")]));
  storage.deleteChat("a");
  assert.deepEqual(ids(storage.listChats()), ["b"]);
  storage.clearChats();
  assert.deepEqual(storage.listChats(), []);
});

test("no more than 50 chats are kept, the oldest going first", () => {
  const { storage } = setup();
  for (let i = 0; i < 53; i++) storage.saveChat(chatOf(`c${i}`, [say("x")]));
  const list = storage.listChats();
  assert.equal(list.length, 50);
  assert.equal(list[0].id, "c52");
  assert.equal(list.at(-1).id, "c3");
});

// ---- Photos are stored small ----

test("a stored photo keeps its thumbnail and media type and nothing else", () => {
  const { ls, storage } = setup();
  storage.saveChat(chatOf("a", [say("look", { image: PHOTO })]));

  const raw = ls.getItem(CHATS_KEY);
  assert.ok(!raw.includes("BBBBBBBB"), "full-size data must not reach localStorage");
  assert.ok(!raw.includes("dataUrl"));
  assert.deepEqual(storage.listChats()[0].messages[0].image, { thumb: PHOTO.thumb, mediaType: "image/jpeg" });
});

test("saving does not alter the chat the caller holds", () => {
  const { storage } = setup();
  const chat = chatOf("a", [say("look", { image: PHOTO })]);
  storage.saveChat(chat);
  assert.equal(chat.messages[0].image.base64, PHOTO.base64);
  assert.equal(chat.updatedAt, undefined);
});

test("a photo with no thumbnail is dropped from the stored message, which keeps its text", () => {
  const { storage } = setup();
  storage.saveChat(chatOf("a", [say("look", { image: { base64: "QQ", mediaType: "image/jpeg" } })]));
  assert.deepEqual(storage.listChats()[0].messages[0], { role: "user", text: "look" });
});

// ---- One cached list, and a way to hear about changes ----

test("listChats returns the same array until something changes", () => {
  const { storage } = setup();
  storage.saveChat(chatOf("a", [say("one")]));
  const first = storage.listChats();
  assert.equal(storage.listChats(), first);
  storage.saveChat(chatOf("b", [say("two")]));
  const second = storage.listChats();
  assert.notEqual(second, first);
  assert.equal(storage.listChats(), second);
});

test("an empty store gives one stable empty array", () => {
  const { storage } = setup();
  assert.equal(storage.listChats(), storage.listChats());
});

test("listChats does not parse the store again while nothing has changed", () => {
  const { ls, storage } = setup();
  storage.saveChat(chatOf("a", [say("one")]));
  storage.listChats();
  let reads = 0;
  const getItem = ls.getItem;
  ls.getItem = (k) => { reads++; return getItem(k); };
  for (let i = 0; i < 10; i++) storage.listChats();
  assert.equal(reads, 0);
});

test("subscribeChats tells listeners about saves, deletes and clears, until they unsubscribe", () => {
  const { storage } = setup();
  let heard = 0;
  const off = storage.subscribeChats(() => heard++);
  storage.saveChat(chatOf("a", [say("one")]));
  storage.deleteChat("a");
  storage.clearChats();
  assert.equal(heard, 3);
  off();
  storage.saveChat(chatOf("b", [say("two")]));
  assert.equal(heard, 3);
});

test("a change from another tab refreshes the list and tells listeners", () => {
  const { ls, events, storage } = setup();
  storage.saveChat(chatOf("a", [say("one")]));
  const before = storage.listChats();
  let heard = 0;
  storage.subscribeChats(() => heard++);

  ls.setItem(CHATS_KEY, JSON.stringify([
    { id: "z", tab: "ask", title: "from elsewhere", messages: [say("hey")], updatedAt: 9 },
  ]));
  events.dispatchEvent(storageEvent(CHATS_KEY));

  assert.equal(heard, 1);
  assert.notEqual(storage.listChats(), before);
  assert.deepEqual(ids(storage.listChats()), ["z"]);
});

test("a storage event for some other key, or a cleared store, is handled correctly", () => {
  const { ls, events, storage } = setup();
  storage.saveChat(chatOf("a", [say("one")]));
  let heard = 0;
  storage.subscribeChats(() => heard++);

  events.dispatchEvent(storageEvent("lifelens.settings.v1"));
  assert.equal(heard, 0);

  ls.map.clear();
  events.dispatchEvent(storageEvent(null));
  assert.equal(heard, 1);
  assert.deepEqual(storage.listChats(), []);
});

test("a storage listener is attached only while someone is subscribed", () => {
  const { events, storage } = setup();
  const seen = [];
  const add = events.addEventListener.bind(events);
  const remove = events.removeEventListener.bind(events);
  events.addEventListener = (...a) => { seen.push("add"); add(...a); };
  events.removeEventListener = (...a) => { seen.push("remove"); remove(...a); };

  const off1 = storage.subscribeChats(() => {});
  const off2 = storage.subscribeChats(() => {});
  off1();
  assert.deepEqual(seen, ["add"]);
  off2();
  assert.deepEqual(seen, ["add", "remove"]);
});

// ---- Running out of room ----

/** A chat that takes about `size` characters to store. */
const heavy = (id, size) => chatOf(id, [say("x".repeat(size))]);

test("when a save does not fit, the oldest other chats make room and the save reports success", () => {
  const { storage } = setup({ quota: 2600 });
  for (const id of ["a", "b", "c"]) assert.equal(storage.saveChat(heavy(id, 700)), true);
  assert.deepEqual(ids(storage.listChats()), ["c", "b", "a"]);

  assert.equal(storage.saveChat(heavy("d", 700)), true);

  assert.deepEqual(ids(storage.listChats()), ["d", "c", "b"]);
});

test("a chat being saved is never the one evicted, even if it is the oldest", () => {
  const { storage } = setup({ quota: 1700 });
  storage.saveChat(heavy("old", 600));
  storage.saveChat(heavy("new", 600));
  // "old" was written first; saving it again makes it newest, and "new" must go.
  assert.equal(storage.saveChat(heavy("old", 900)), true);
  assert.deepEqual(ids(storage.listChats()), ["old"]);
});

test("a chat too big to store even alone reports false and costs the others nothing", () => {
  const { ls, storage } = setup({ quota: 2000 });
  storage.saveChat(heavy("a", 300));
  const kept = ls.getItem(CHATS_KEY);

  assert.equal(storage.saveChat(heavy("huge", 5000)), false);

  assert.equal(ls.getItem(CHATS_KEY), kept);
  assert.deepEqual(ids(storage.listChats()), ["a"]);
});

test("a store that refuses every write reports false and never throws", () => {
  const { ls, storage } = setup();
  ls.setItem = () => { throw new DOMException("denied", "SecurityError"); };
  assert.equal(storage.saveChat(chatOf("a", [say("x")])), false);
  assert.deepEqual(storage.listChats(), []);
});

// ---- Reading what is there, however damaged ----

test("anything that is not a well-formed chat or message is dropped, not thrown on", () => {
  const { ls, storage } = setup();
  ls.setItem(CHATS_KEY, JSON.stringify([
    null, 7, "text", [],
    { tab: "ask", messages: [] },
    { id: "bad-tab", tab: "scan", messages: [] },
    { id: "bad-messages", tab: "ask", messages: "nope" },
    {
      id: "ok", tab: "cook", title: 12, updatedAt: "yesterday",
      messages: [
        null, 3, { role: "system", text: "x" },
        { role: "user", text: 5 },
        { role: "user", text: "kept", image: { thumb: 4 } },
        { role: "user", text: "pic", image: { thumb: "data:image/jpeg;base64,AA", mediaType: "image/jpeg", base64: "FULL" } },
        { role: "assistant" },
        { role: "assistant", reply: "not an object" },
        { role: "assistant", reply: ["array"] },
        { role: "assistant", reply: { message: "fine" } },
      ],
    },
  ]));

  const list = storage.listChats();

  assert.deepEqual(ids(list), ["ok"]);
  assert.equal(list[0].title, "");
  assert.equal(list[0].updatedAt, 0);
  assert.deepEqual(list[0].messages, [
    { role: "user", text: "" },
    { role: "user", text: "kept" },
    { role: "user", text: "pic", image: { thumb: "data:image/jpeg;base64,AA", mediaType: "image/jpeg" } },
    { role: "assistant", reply: { message: "fine" } },
  ]);
});

test("a reply with malformed parts is repaired so the message view cannot crash on it", () => {
  const { ls, storage } = setup();
  ls.setItem(CHATS_KEY, JSON.stringify([{
    id: "a", tab: "cook", messages: [{ role: "assistant", reply: {
      message: "Try these",
      dishes: "oops",
      recipe: { name: "Soup", ingredients: "none", steps: [1, "stir"] },
      chips: ["more", 3, null],
      goal: { not: "a string" },
      sources: [{ url: "https://a.example", title: "A" }, { title: "no url" }, "str"],
    } }],
  }]));

  const r = storage.listChats()[0].messages[0].reply;

  assert.equal(r.message, "Try these");
  assert.deepEqual(r.dishes, []);
  assert.deepEqual(r.recipe, { name: "Soup", ingredients: [], steps: ["stir"] });
  assert.deepEqual(r.chips, ["more"]);
  assert.equal(r.goal, "");
  assert.deepEqual(r.sources, [{ url: "https://a.example", title: "A" }]);
});

test("a dish list keeps real dishes and drops the rest", () => {
  const { ls, storage } = setup();
  ls.setItem(CHATS_KEY, JSON.stringify([{
    id: "a", tab: "cook", messages: [{ role: "assistant", reply: {
      message: "m", dishes: [{ name: "Fried rice", minutes: 15, have: ["rice"] }, null, { minutes: 3 }, "x"],
    } }],
  }]));
  assert.deepEqual(storage.listChats()[0].messages[0].reply.dishes, [{ name: "Fried rice", minutes: 15, have: ["rice"] }]);
});

test("an unparseable or non-list store reads as no chats", () => {
  const { ls, storage } = setup();
  ls.setItem(CHATS_KEY, "{broken");
  assert.deepEqual(storage.listChats(), []);

  ls.setItem(CHATS_KEY, JSON.stringify({ not: "a list" }));
  const fresh = createStorage({ backend: ls, events: new EventTarget() });
  assert.deepEqual(fresh.listChats(), []);
});

// ---- Chats saved before photos were stored small ----

const LEGACY_PHOTO = { dataUrl: "data:image/jpeg;base64,AAAA", base64: "AAAA", mediaType: "image/jpeg" };
const legacyStore = () => JSON.stringify([
  { id: "old1", tab: "ask", title: "Old", updatedAt: 500, messages: [
    say("what is this", { image: LEGACY_PHOTO }), reply("a thing"),
  ] },
  { id: "old2", tab: "cook", title: "Older", updatedAt: 400, messages: [say("eggs")] },
]);
const thumbOf = async (dataUrl) => `thumb(${dataUrl})`;

test("migrateLegacyChats moves v1 chats to v2 with thumbnails and removes v1", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());

  const moved = await storage.migrateLegacyChats(thumbOf);

  assert.equal(moved, 2);
  assert.equal(ls.getItem(LEGACY_CHATS_KEY), null);
  const list = storage.listChats();
  assert.deepEqual(ids(list), ["old1", "old2"]);
  assert.deepEqual(list[0].messages[0].image, { thumb: "thumb(data:image/jpeg;base64,AAAA)", mediaType: "image/jpeg" });
  assert.deepEqual(list[0].messages[1], reply("a thing"));
  assert.equal(list[0].updatedAt, 500);
  assert.ok(!ls.getItem(CHATS_KEY).includes("AAAA\""), "no full-size data in v2");
});

test("migrateLegacyChats is safe on every start: with nothing to do it does nothing", async () => {
  const { ls, storage } = setup();
  let made = 0;
  const counting = async (u) => { made++; return u; };

  assert.equal(await storage.migrateLegacyChats(counting), 0);
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());
  await storage.migrateLegacyChats(counting);
  const afterFirst = ls.getItem(CHATS_KEY);
  assert.equal(await storage.migrateLegacyChats(counting), 0);

  assert.equal(made, 1);
  assert.equal(ls.getItem(CHATS_KEY), afterFirst);
});

test("two migrations started together do the work once", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());
  let made = 0;
  const counting = async (u) => { made++; return u; };

  const [a, b] = await Promise.all([storage.migrateLegacyChats(counting), storage.migrateLegacyChats(counting)]);

  assert.equal(made, 1);
  assert.equal(a, b);
  assert.equal(storage.listChats().length, 2);
});

test("a chat already in v2 wins over the same chat from v1", async () => {
  const { ls, storage } = setup();
  storage.saveChat(chatOf("old1", [say("newer version")]));
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());

  await storage.migrateLegacyChats(thumbOf);

  const list = storage.listChats();
  assert.deepEqual(ids(list).sort(), ["old1", "old2"]);
  assert.equal(list.find((c) => c.id === "old1").messages[0].text, "newer version");
});

test("a photo that cannot be thumbnailed is dropped but its message is kept", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());

  await storage.migrateLegacyChats(async () => { throw new Error("no canvas"); });

  assert.deepEqual(storage.listChats()[0].messages[0], { role: "user", text: "what is this" });
  assert.equal(ls.getItem(LEGACY_CHATS_KEY), null);
});

test("a v1 photo with only base64 is thumbnailed from that", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, JSON.stringify([
    { id: "x", tab: "ask", messages: [say("hm", { image: { base64: "ZZZZ", mediaType: "image/png" } })] },
  ]));
  const seen = [];

  await storage.migrateLegacyChats(async (u) => { seen.push(u); return "t"; });

  assert.deepEqual(seen, ["data:image/png;base64,ZZZZ"]);
});

test("if the migrated chats cannot be stored, v1 is left exactly as it was", async () => {
  const { ls, storage } = setup({ quota: 2000 });
  const raw = JSON.stringify([
    { id: "a", tab: "ask", messages: [say("hi", { image: LEGACY_PHOTO })], updatedAt: 1 },
  ]);
  ls.setItem(LEGACY_CHATS_KEY, raw);

  // A thumbnail too big for the quota, so the new copy cannot be written.
  assert.equal(await storage.migrateLegacyChats(async () => "t".repeat(5000)), 0);

  assert.equal(ls.getItem(LEGACY_CHATS_KEY), raw);
  assert.deepEqual(storage.listChats(), []);
});

test("v1 data that is not valid JSON is left alone", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, "{broken");
  assert.equal(await storage.migrateLegacyChats(thumbOf), 0);
  assert.equal(ls.getItem(LEGACY_CHATS_KEY), "{broken");
});

test("migration tells subscribers the list changed", async () => {
  const { ls, storage } = setup();
  ls.setItem(LEGACY_CHATS_KEY, legacyStore());
  let heard = 0;
  storage.subscribeChats(() => heard++);
  await storage.migrateLegacyChats(thumbOf);
  assert.ok(heard >= 1);
});

test("v1 has room freed for v2 when both cannot sit side by side", async () => {
  // v1 fills the quota; v2 is far smaller but cannot be written until v1 is gone.
  const legacy = JSON.stringify([
    { id: "a", tab: "ask", updatedAt: 1, messages: [say("hi", { image: { ...LEGACY_PHOTO, base64: "Q".repeat(1500) } })] },
  ]);
  const { ls, storage } = setup({ quota: legacy.length + 40 });
  ls.map.set(LEGACY_CHATS_KEY, legacy);

  assert.equal(await storage.migrateLegacyChats(thumbOf), 1);

  assert.equal(ls.getItem(LEGACY_CHATS_KEY), null);
  assert.deepEqual(ids(storage.listChats()), ["a"]);
});
