/** localStorage persistence for settings and saved chats. Versioned, defensive.
 *
 * Saved chats keep photos as thumbnails only: a full-size photo is worth half
 * a megabyte or more, and the browser gives a page about five. When the store
 * is full the oldest chats make room for the one being saved. */
import { dataUrlOf } from "./image.js";

const SETTINGS_KEY = "lifelens.settings.v1";
export const CHATS_KEY = "lifelens.chats.v2";
export const LEGACY_CHATS_KEY = "lifelens.chats.v1";
export const MAX_CHATS = 50;
const TABS = ["cook", "ask"];

const DEFAULT_SETTINGS = { theme: "auto", webSearchDefault: false, tipsOnStart: true };

// ---- Cleaning what comes out of storage ----

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" ? v : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string") : []);

/** Apply `fix` to each key of `obj` that is present, leaving absent keys absent. */
function tidy(obj, fixes) {
  const out = { ...obj };
  for (const [key, fix] of Object.entries(fixes)) if (key in out) out[key] = fix(out[key]);
  return out;
}

function cleanDish(d) {
  if (!isObject(d) || typeof d.name !== "string" || !d.name) return null;
  return tidy(d, {
    id: (v) => (typeof v === "number" ? String(v) : text(v)),
    cuisine: text, difficulty: text, minutes: num, serves: num, have: strings, nice_to_add: strings,
  });
}

function cleanRecipe(r) {
  if (!isObject(r) || typeof r.name !== "string" || !r.name) return null;
  const ingredient = (i) => (isObject(i) ? tidy({ item: "", amount: "", ...i }, { item: text, amount: text }) : null);
  return tidy(r, {
    cuisine: text, minutes: num, serves: num, steps: strings,
    ingredients: (v) => (Array.isArray(v) ? v.map(ingredient).filter(Boolean) : []),
  });
}

function cleanSource(s) {
  return isObject(s) && typeof s.url === "string" ? { ...s, url: s.url, title: text(s.title) } : null;
}

/** A reply the message view can render without checking every field. Fields
 * the reply does not have stay absent. */
function cleanReply(reply) {
  if (!isObject(reply)) return null;
  const out = tidy(reply, {
    message: text,
    steps: strings,
    caution: text,
    goal: text,
    chips: strings,
    dishes: (v) => (Array.isArray(v) ? v.map(cleanDish).filter(Boolean) : []),
    recipe: cleanRecipe,
    sources: (v) => (Array.isArray(v) ? v.map(cleanSource).filter(Boolean) : []),
  });
  return out;
}

/** What a stored photo keeps: a thumbnail and its type. */
function cleanImage(image) {
  if (!isObject(image) || typeof image.thumb !== "string" || !image.thumb) return undefined;
  return { thumb: image.thumb, mediaType: text(image.mediaType) || "image/jpeg" };
}

function cleanMessage(m) {
  if (!isObject(m)) return null;
  if (m.role === "user") {
    const image = cleanImage(m.image);
    return image ? { role: "user", text: text(m.text), image } : { role: "user", text: text(m.text) };
  }
  if (m.role === "assistant") {
    const reply = cleanReply(m.reply);
    return reply ? { role: "assistant", reply } : null;
  }
  return null;
}

/** A chat made safe to render and to store, or null if it is not a chat. */
export function sanitizeChat(c) {
  if (!isObject(c) || typeof c.id !== "string" || !c.id) return null;
  if (!TABS.includes(c.tab) || !Array.isArray(c.messages)) return null;
  return {
    id: c.id,
    tab: c.tab,
    title: text(c.title),
    updatedAt: num(c.updatedAt),
    messages: c.messages.map(cleanMessage).filter(Boolean),
  };
}

function sanitizeList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(sanitizeChat).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---- The store ----

/** The browser's own localStorage, looked up at the moment it is used so that
 * a browser that denies it (or has none) fails one call rather than the import. */
const browserBackend = {
  getItem: (k) => globalThis.localStorage.getItem(k),
  setItem: (k, v) => globalThis.localStorage.setItem(k, v),
  removeItem: (k) => globalThis.localStorage.removeItem(k),
};

/** backend: a localStorage-shaped object. events: where "storage" events from
 * other tabs arrive (the window). now: the clock. */
export function createStorage({
  backend = browserBackend,
  events = typeof window !== "undefined" ? window : null,
  now = Date.now,
} = {}) {
  const listeners = new Set();
  let cache = null; // the sanitised list, handed out as is until something changes
  let migrating = null;

  const get = (key) => { try { return backend.getItem(key); } catch { return null; } };
  const set = (key, value) => {
    try { backend.setItem(key, value); return true; } catch { return false; }
  };
  const remove = (key) => { try { backend.removeItem(key); } catch { /* denied */ } };
  const readJson = (key, fallback) => {
    try {
      const raw = get(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };

  const changed = () => listeners.forEach((notify) => notify());

  // ---- Settings ----

  function getSettings() {
    const saved = readJson(SETTINGS_KEY, {});
    return { ...DEFAULT_SETTINGS, ...(isObject(saved) ? saved : {}) };
  }

  function saveSettings(patch) {
    const next = { ...getSettings(), ...patch };
    set(SETTINGS_KEY, JSON.stringify(next));
    return next;
  }

  // ---- Chats ----

  function listChats() {
    cache ??= sanitizeList(readJson(CHATS_KEY, []));
    return cache;
  }

  /** Write the list, letting the oldest chats go (the list is newest first)
   * until it fits. The first chat is never dropped: true if it was stored. */
  function commit(chats) {
    let next = chats.slice(0, MAX_CHATS);
    for (;;) {
      if (set(CHATS_KEY, JSON.stringify(next))) {
        cache = next;
        changed();
        return true;
      }
      if (next.length <= 1) return false;
      next = next.slice(0, -1);
    }
  }

  function saveChat(chat) {
    const stored = sanitizeChat({ ...chat, updatedAt: now() });
    if (!stored) return false;
    return commit([stored, ...listChats().filter((c) => c.id !== stored.id)]);
  }

  function deleteChat(id) {
    const rest = listChats().filter((c) => c.id !== id);
    if (rest.length === listChats().length) return;
    if (set(CHATS_KEY, JSON.stringify(rest))) { cache = rest; changed(); }
  }

  function clearChats() {
    if (set(CHATS_KEY, "[]")) { cache = []; changed(); }
  }

  /** Call `listener` whenever the saved chats change, here or in another tab. */
  function subscribeChats(listener) {
    if (listeners.size === 0) events?.addEventListener("storage", onStorage);
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener)) return;
      if (listeners.size === 0) events?.removeEventListener("storage", onStorage);
    };
  }

  function onStorage(e) {
    if (e.key !== null && e.key !== CHATS_KEY) return;
    cache = null;
    changed();
  }

  // ---- Chats saved by the first version, photos and all ----

  async function migrate(makeThumb) {
    const raw = get(LEGACY_CHATS_KEY);
    if (!raw) return 0;
    let old;
    try { old = JSON.parse(raw); } catch { return 0; }
    if (!Array.isArray(old)) return 0;

    const moved = [];
    for (const c of old) {
      if (!isObject(c) || !Array.isArray(c.messages)) continue;
      const messages = [];
      for (const m of c.messages) {
        if (isObject(m) && m.role === "user" && isObject(m.image)) {
          let thumb = "";
          try {
            const url = dataUrlOf(m.image);
            thumb = url ? await makeThumb(url) : "";
          } catch { /* a photo that will not shrink is dropped; the words stay */ }
          messages.push({ ...m, image: thumb ? { thumb, mediaType: m.image.mediaType } : undefined });
        } else {
          messages.push(m);
        }
      }
      const clean = sanitizeChat({ ...c, messages });
      if (clean) moved.push(clean);
    }

    // Anything already in v2 is newer than anything in v1.
    const have = new Set(listChats().map((c) => c.id));
    const additions = moved.filter((c) => !have.has(c.id));
    const merged = [...listChats(), ...additions].sort((a, b) => b.updatedAt - a.updatedAt);
    const fresh = additions.length;

    if (fresh > 0 && !commit(merged)) {
      // The old copy may be what fills the store. Make room, and put it back if that did not help.
      remove(LEGACY_CHATS_KEY);
      if (!commit(merged)) {
        set(LEGACY_CHATS_KEY, raw);
        return 0;
      }
    }
    remove(LEGACY_CHATS_KEY);
    return fresh;
  }

  /** Bring chats saved under the first storage format into the current one.
   * makeThumb(dataUrl) -> Promise<thumbnail data URL>. Safe on every start: once
   * the old chats are moved there is nothing left to do. Resolves to how many
   * chats were moved. */
  function migrateLegacyChats(makeThumb) {
    migrating ??= migrate(makeThumb).finally(() => { migrating = null; });
    return migrating;
  }

  return {
    getSettings, saveSettings, listChats, saveChat, deleteChat, clearChats, subscribeChats, migrateLegacyChats,
  };
}

/** The one store the app shares. */
const shared = createStorage();
export const {
  getSettings, saveSettings, listChats, saveChat, deleteChat, clearChats, subscribeChats, migrateLegacyChats,
} = shared;
export const storage = shared;

export function newChat(tab) {
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, tab, title: "", messages: [] };
}

export function titleFrom(text) {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length > 32 ? t.slice(0, 31) + "…" : t || "New chat";
}
