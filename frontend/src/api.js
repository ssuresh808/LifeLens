/** Client for the LifeLens backend. The Anthropic key never touches the phone. */
import { WAKING_AFTER_MS, apiStatus } from "./status.js";

// How long a failed request waits for the tracker to work out why: just past
// the point where it would call the host "waking".
export const VERDICT_WAIT_MS = WAKING_AFTER_MS + 500;

/** A request unanswered for this long is abandoned. The proxy in front of the
 * API gives up at two minutes; this lands a little before it. */
export const REQUEST_TIMEOUT_MS = 110_000;
export const TIMEOUT_MESSAGE = "That took too long, so LifeLens stopped waiting. Try again.";

// The server's limits on one replayed turn, in characters.
export const MAX_USER_CHARS = 4000;
export const MAX_ASSISTANT_CHARS = 20_000;

const NO_CONNECTION = "Couldn't reach LifeLens. Check your connection and try again.";

/** After a failure, give the tracker a moment to find out whether the API is
 * down, so the visitor is told what is going on instead of a status code. */
function verdict(status) {
  let timer;
  const patience = new Promise((resolve) => { timer = setTimeout(resolve, VERDICT_WAIT_MS); });
  return Promise.race([status.noteFailure(), patience]).finally(() => clearTimeout(timer));
}

/** The server's own explanation, when it sent one a person can read. FastAPI
 * sends a string for its own errors and a list for validation errors. */
function reason(detail) {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && typeof detail[0]?.msg === "string") return detail[0].msg;
  return "";
}

const cancelled = () => new DOMException("The request was cancelled.", "AbortError");

/** POST JSON to the backend and keep the status tracker posted on how it went.
 * A request the caller cancels is not a failure and tells the tracker nothing. */
async function post(status, path, body, what, { signal } = {}) {
  if (signal?.aborted) throw cancelled();
  status.checkIfUnsure();
  const wire = new AbortController();
  let timedOut = false;
  const onAbort = () => wire.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => { timedOut = true; wire.abort(); }, REQUEST_TIMEOUT_MS);
  const ended = () => {
    if (signal?.aborted) throw cancelled();
    if (timedOut) {
      status.noteFailure();
      throw new Error(TIMEOUT_MESSAGE);
    }
  };
  try {
    let res;
    try {
      res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: wire.signal,
      });
    } catch {
      ended();
      await verdict(status);
      throw new Error(NO_CONNECTION);
    }
    const data = await res.json().catch(() => undefined);
    ended();
    if (res.ok && data !== undefined) {
      status.noteSuccess();
      return data;
    }
    // A server error, or a 200 that is not JSON and so did not come from the
    // API: it may be paused, suspended, or still booting.
    const suspect = res.ok || res.status >= 500;
    if (suspect) await verdict(status);
    if (signal?.aborted) throw cancelled();
    const said = reason(data?.detail);
    if (said) throw new Error(said);
    const phase = suspect ? status.get() : "ready";
    // These can still be on screen after the app recovers, so they describe
    // what happened to this request, not what the server is doing now.
    if (phase === "offline") throw new Error("The live demo went offline before this could be answered.");
    if (phase === "unreachable") throw new Error(NO_CONNECTION);
    if (phase !== "ready") throw new Error("The server was still waking up. Give it a few seconds, then try again.");
    throw new Error(res.ok ? `${what} came back unreadable. Try again in a moment.` : `${what} failed (${res.status})`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Where the visitor is, as the browser knows it. Either may be unavailable. */
export function browserLocale() {
  try { return globalThis.navigator?.language || undefined; } catch { return undefined; }
}
export function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

/** The optional locale and time zone fields, left out when unknown. */
function whereabouts(env) {
  const out = {};
  const locale = env.locale?.();
  const timeZone = env.timeZone?.();
  if (locale) out.locale = locale;
  if (timeZone) out.time_zone = timeZone;
  return out;
}

function scanBody({ mode, mediaType, base64, note = "", webSearch = false }, env) {
  return {
    mode,
    media_type: mediaType,
    image_base64: base64,
    note,
    web_search: webSearch,
    ...whereabouts(env),
  };
}

/** Cut text to at most max characters, ending on a whole character. */
function clip(text, max) {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // half an emoji
  return `${cut}…`;
}

/** A reply too long to replay whole becomes {"message": ...} alone, with the
 * message cut until the JSON (quotes and newlines escape longer) fits. */
function messageOnly(message) {
  const text = typeof message === "string" && message ? message : "...";
  const wire = (n) => JSON.stringify({ message: clip(text, n) });
  // Longest cut that fits: the JSON only gets longer as the cut does.
  let fit = 1;
  for (let lo = 1, hi = text.length; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if (wire(mid).length <= MAX_ASSISTANT_CHARS) { fit = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return wire(fit);
}

/** Derive wire text from an assistant message's stored reply object.
 * Replays the exact JSON Berry produced (minus empty fields): prose summaries
 * like "Recipe given: X" taught the model to answer with summaries instead of
 * filling the recipe field. */
function assistantWireText(m) {
  if (m.text) return clip(m.text, MAX_ASSISTANT_CHARS);
  const r = m.reply;
  if (!r) return "...";
  const compact = {};
  for (const [k, v] of Object.entries(r)) {
    if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    compact[k] = v;
  }
  if (!Object.keys(compact).length) return "...";
  const json = JSON.stringify(compact);
  return json.length <= MAX_ASSISTANT_CHARS ? json : messageOnly(r.message);
}

/** A Cook/Ask conversation turn. messages: [{role, text, image?}] where
 * image = {base64, mediaType}. Only the 2 most recent images are sent, and
 * only those that still have their pixels (a chat reloaded from storage keeps
 * a thumbnail, not the photo). Turns are cut to the server's limits.
 * context: optional app-state note (e.g. tapped meal preferences) appended to
 * the outgoing copy of the latest user message, never stored or displayed. */
function chatBody({ tab, webSearch, messages, context = "" }, env) {
  // cap at 30, then drop any leading assistant turns so first role is always user
  let recent = messages.slice(-30);
  while (recent.length > 0 && recent[0].role === "assistant") recent = recent.slice(1);
  const wire = recent.map((m) => ({
    role: m.role,
    text: m.role === "assistant" ? assistantWireText(m) : clip(m.text || "", MAX_USER_CHARS),
  }));
  let imagesLeft = 2;
  for (let i = recent.length - 1; i >= 0 && imagesLeft > 0; i--) {
    if (recent[i].role === "user" && recent[i].image?.base64) {
      wire[i].image_base64 = recent[i].image.base64;
      wire[i].media_type = recent[i].image.mediaType;
      imagesLeft--;
    }
  }
  const last = wire[wire.length - 1];
  if (context && last?.role === "user") {
    const note = clip(context, MAX_USER_CHARS);
    const own = recent[recent.length - 1].text || "";
    const room = MAX_USER_CHARS - note.length - 2;
    last.text = own && room > 0 ? `${clip(own, room)}\n\n${note}` : note;
  }
  return { tab, web_search: webSearch, messages: wire, ...whereabouts(env) };
}

/** The two calls the app makes, reporting to the given status tracker. Each
 * takes {signal} to be cancelled. env supplies the visitor's locale and time
 * zone; the default sends neither. */
export function createClient(status, env = {}) {
  return {
    scanImage: (scan, opts) => post(status, "/scan", scanBody(scan, env), "Scan", opts),
    sendChat: (turn, opts) => post(status, "/chat", chatBody(turn, env), "Chat", opts),
  };
}

export const { scanImage, sendChat } = createClient(apiStatus, {
  locale: browserLocale,
  timeZone: browserTimeZone,
});
