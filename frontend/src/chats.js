/** The chat store: which conversation is open in each tab, which requests are
 * in flight, and where each reply goes. No React in here; a component reads it
 * with useSyncExternalStore(chatStore.subscribe, chatStore.getSnapshot).
 *
 * The rule that keeps replies out of the wrong chat: a request is tied to the
 * chat's id when it is sent. Whatever the user does meanwhile (open another
 * chat, start a new one, delete this one), the reply is saved under that id,
 * and it reaches the screen only if that chat is still the one open. */
import { sendChat as apiSendChat } from "./api.js";
import * as realStorage from "./storage.js";
import { titleFrom } from "./storage.js";

const TABS = ["cook", "ask"];
const FALLBACK_ERROR = "Something hiccuped. Try again?";

const without = (obj, key) => {
  if (!(key in obj)) return obj;
  const { [key]: _gone, ...rest } = obj;
  return rest;
};

const defaultId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** sendChat(turn, {signal}) -> Promise<reply>. storage: saveChat (true when
 * stored), deleteChat, clearChats. newId: () => a new chat id. now: the clock. */
export function createChatStore({ sendChat, storage, newId = defaultId, now = Date.now }) {
  const blank = (tab) => ({ id: newId(), tab, title: "", messages: [] });

  let state = {
    open: { cook: blank("cook"), ask: blank("ask") },
    pending: {},
    errors: {},
    saveFailed: false,
  };
  const listeners = new Set();

  // Behind the snapshot:
  const inflight = new Map(); // chat id -> { controller }, the one live request for it
  const detached = new Map(); // chat id -> the session's copy of a chat that is pending or failed but not open
  const sent = new Map(); // chat id -> the context the model last answered
  const tried = new Map(); // chat id -> the context on the latest attempt, for retry

  /** One new snapshot, one notification. */
  const update = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((notify) => notify());
  };

  const forget = (id) => {
    inflight.delete(id);
    detached.delete(id);
    sent.delete(id);
    tried.delete(id);
  };

  const isOpen = (id) => TABS.some((t) => state.open[t].id === id);

  /** Put `chat` in its tab. The chat it replaces is kept aside if it is still being worked on. */
  const show = (chat) => {
    const old = state.open[chat.tab];
    if (old.id !== chat.id && (inflight.has(old.id) || state.errors[old.id])) detached.set(old.id, old);
    detached.delete(chat.id);
    return { ...state.open, [chat.tab]: chat };
  };

  /** Save the chat and record whether it fit. */
  const persist = (chat) => storage.saveChat(chat) !== false;

  /** Ask about `chat`'s messages. The user's message is already in it and saved. */
  function request(chat, webSearch, context) {
    const controller = new AbortController();
    const token = { controller };
    inflight.set(chat.id, token);
    tried.set(chat.id, context);

    const live = () => inflight.get(chat.id) === token;

    sendChat({ tab: chat.tab, webSearch, messages: chat.messages, context }, { signal: controller.signal })
      .then((reply) => {
        if (!live()) return; // cancelled, removed, or cleared: nobody is waiting for this
        inflight.delete(chat.id);
        if (context) sent.set(chat.id, context);
        const here = state.open[chat.tab].id === chat.id ? state.open[chat.tab] : detached.get(chat.id) || chat;
        const done = { ...here, messages: [...here.messages, { role: "assistant", reply }] };
        const stored = persist(done);
        const open = isOpen(chat.id) ? { ...state.open, [chat.tab]: done } : state.open;
        detached.delete(chat.id);
        update({ open, pending: without(state.pending, chat.id), saveFailed: !stored });
      })
      .catch((err) => {
        if (!live() || err?.name === "AbortError") return;
        inflight.delete(chat.id);
        update({
          pending: without(state.pending, chat.id),
          errors: { ...state.errors, [chat.id]: err?.message || FALLBACK_ERROR },
        });
      });
  }

  /** Add the user's message to the open chat in `tab` and ask Berry. */
  function send(tab, { text = "", image, webSearch = false, context = "" } = {}) {
    const chat = state.open[tab];
    if (!chat || inflight.has(chat.id)) return;
    const body = text.trim();
    // A note the model has already been given for this chat is not worth a message on its own.
    const note = context && context !== sent.get(chat.id) ? context : "";
    if (!body && !image && !note) return;

    const message = image ? { role: "user", text: body, image } : { role: "user", text: body };
    const updated = {
      ...chat,
      title: chat.title || titleFrom(body || "📷 photo"),
      messages: [...chat.messages, message],
    };
    const stored = persist(updated);
    update({
      open: { ...state.open, [tab]: updated },
      pending: { ...state.pending, [chat.id]: { startedAt: now() } },
      errors: without(state.errors, chat.id),
      saveFailed: !stored,
    });
    request(updated, webSearch, note);
  }

  /** Ask again about the open chat's messages after a failure. */
  function retry(tab, { webSearch = false } = {}) {
    const chat = state.open[tab];
    if (!chat || inflight.has(chat.id) || chat.messages.at(-1)?.role !== "user") return;
    update({
      pending: { ...state.pending, [chat.id]: { startedAt: now() } },
      errors: without(state.errors, chat.id),
    });
    request(chat, webSearch, tried.get(chat.id) || "");
  }

  /** Stop waiting for a chat's reply. The user's message stays; no error is recorded. */
  function cancel(chatId) {
    const token = inflight.get(chatId);
    if (!token) return;
    inflight.delete(chatId);
    token.controller.abort();
    if (!isOpen(chatId)) detached.delete(chatId);
    update({ pending: without(state.pending, chatId) });
  }

  function openChat(chat) {
    if (!chat || !TABS.includes(chat.tab)) return;
    if (state.open[chat.tab].id === chat.id) return;
    // This session's own copy still has the full photos; the saved one has thumbnails.
    update({ open: show(detached.get(chat.id) || chat) });
  }

  function startNew(tab) {
    if (!TABS.includes(tab)) return;
    update({ open: show(blank(tab)) });
  }

  function removeChat(id) {
    storage.deleteChat(id);
    const known = isOpen(id) || inflight.has(id) || detached.has(id) || id in state.errors;
    if (!known) return;
    inflight.get(id)?.controller.abort();
    forget(id);
    const open = { ...state.open };
    for (const tab of TABS) if (open[tab].id === id) open[tab] = blank(tab);
    update({ open, pending: without(state.pending, id), errors: without(state.errors, id) });
  }

  function clearAll() {
    storage.clearChats();
    for (const token of inflight.values()) token.controller.abort();
    inflight.clear();
    detached.clear();
    sent.clear();
    tried.clear();
    update({
      open: { cook: blank("cook"), ask: blank("ask") },
      pending: {},
      errors: {},
      saveFailed: false,
    });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => state,
    send, retry, cancel, openChat, startNew, removeChat, clearAll,
  };
}

/** The store the app shares, over the real API client and localStorage. */
export const chatStore = createChatStore({ sendChat: apiSendChat, storage: realStorage });
