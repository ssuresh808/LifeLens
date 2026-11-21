/** Client for the LifeLens backend. The Anthropic key never touches the phone. */
import { WAKING_AFTER_MS, apiStatus } from "./status.js";

// How long a failed request waits for the tracker to work out why: just past
// the point where it would call the host "waking".
export const VERDICT_WAIT_MS = WAKING_AFTER_MS + 500;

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

/** POST JSON to the backend and keep the status tracker posted on how it went. */
async function post(status, path, body, what) {
  status.checkIfUnsure();
  let res;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    await verdict(status);
    throw new Error(NO_CONNECTION);
  }
  const data = await res.json().catch(() => undefined);
  if (res.ok && data !== undefined) {
    status.noteSuccess();
    return data;
  }
  // A server error, or a 200 that is not JSON and so did not come from the
  // API: it may be paused, suspended, or still booting.
  const suspect = res.ok || res.status >= 500;
  if (suspect) await verdict(status);
  const said = reason(data?.detail);
  if (said) throw new Error(said);
  const phase = suspect ? status.get() : "ready";
  // These can still be on screen after the app recovers, so they describe
  // what happened to this request, not what the server is doing now.
  if (phase === "offline") throw new Error("The live demo went offline before this could be answered.");
  if (phase === "unreachable") throw new Error(NO_CONNECTION);
  if (phase !== "ready") throw new Error("The server was still waking up. Give it a few seconds, then try again.");
  throw new Error(res.ok ? `${what} came back unreadable. Try again in a moment.` : `${what} failed (${res.status})`);
}

function scanBody({ mode, mediaType, base64, note = "", webSearch = false }) {
  return {
    mode,
    media_type: mediaType,
    image_base64: base64,
    note,
    web_search: webSearch,
  };
}

/** Derive wire text from an assistant message's stored reply object.
 * Replays the exact JSON Berry produced (minus empty fields): prose summaries
 * like "Recipe given: X" taught the model to answer with summaries instead of
 * filling the recipe field. */
function assistantWireText(m) {
  if (m.text) return m.text;
  const r = m.reply;
  if (!r) return "...";
  const compact = {};
  for (const [k, v] of Object.entries(r)) {
    if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    compact[k] = v;
  }
  return Object.keys(compact).length ? JSON.stringify(compact) : "...";
}

/** A Cook/Ask conversation turn. messages: [{role, text, image?}] where
 * image = {base64, mediaType}. Only the 2 most recent images are sent.
 * context: optional app-state note (e.g. tapped meal preferences) appended to
 * the outgoing copy of the latest user message, never stored or displayed. */
function chatBody({ tab, webSearch, messages, context = "" }) {
  // cap at 30, then drop any leading assistant turns so first role is always user
  let recent = messages.slice(-30);
  while (recent.length > 0 && recent[0].role === "assistant") recent = recent.slice(1);
  const wire = recent.map((m) => ({
    role: m.role,
    text: m.role === "assistant" ? assistantWireText(m) : (m.text || ""),
  }));
  let imagesLeft = 2;
  for (let i = recent.length - 1; i >= 0 && imagesLeft > 0; i--) {
    if (recent[i].role === "user" && recent[i].image) {
      wire[i].image_base64 = recent[i].image.base64;
      wire[i].media_type = recent[i].image.mediaType;
      imagesLeft--;
    }
  }
  const last = wire[wire.length - 1];
  if (context && last?.role === "user") {
    last.text = last.text ? `${last.text}\n\n${context}` : context;
  }
  return { tab, web_search: webSearch, messages: wire };
}

/** The two calls the app makes, reporting to the given status tracker. */
export function createClient(status) {
  return {
    scanImage: (scan) => post(status, "/scan", scanBody(scan), "Scan"),
    sendChat: (turn) => post(status, "/chat", chatBody(turn), "Chat"),
  };
}

export const { scanImage, sendChat } = createClient(apiStatus);
