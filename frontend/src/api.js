/** Client for the LifeLens backend. The Anthropic key never touches the phone. */
import { apiStatus } from "./status.js";

/** POST JSON to the backend, telling the status tracker how it went: a server
 * error or a dropped connection may mean the API has been paused or suspended. */
async function post(path, body, what) {
  apiStatus.checkIfStale();
  let res;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    apiStatus.noteFailure();
    throw new Error("Couldn't reach LifeLens. Check your connection and try again.");
  }
  if (!res.ok) {
    if (res.status >= 500) apiStatus.noteFailure();
    const detail = (await res.json().catch(() => ({}))).detail;
    throw new Error(detail || `${what} failed (${res.status})`);
  }
  apiStatus.noteSuccess();
  return res.json();
}

export function scanImage({ mode, mediaType, base64, note = "", webSearch = false }) {
  return post("/scan", {
    mode,
    media_type: mediaType,
    image_base64: base64,
    note,
    web_search: webSearch,
  }, "Scan");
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

/** Send a Cook/Ask conversation turn. messages: [{role, text, image?}] where
 * image = {base64, mediaType}. Only the 2 most recent images are sent.
 * context: optional app-state note (e.g. tapped meal preferences) appended to
 * the outgoing copy of the latest user message, never stored or displayed. */
export async function sendChat({ tab, webSearch, messages, context = "" }) {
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
  return post("/chat", { tab, web_search: webSearch, messages: wire }, "Chat");
}
