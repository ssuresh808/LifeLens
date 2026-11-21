/** Can the backend take a request right now? One GET /health answers it. */

export const WAKING_AFTER_MS = 1500; // a question still unanswered by now means the host is booting
export const GIVE_UP_AFTER_MS = 150_000; // a cold start can run a minute or two; the proxy in front gives up at two
export const RETRY_DELAY_MS = 2000; // pause between questions while the host is not ready
export const STALE_AFTER_MS = 10 * 60_000; // free hosts doze off after about 15 idle minutes

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Render answers every path of a suspended service with a 503, a short page,
 * and this routing header. That is the host saying the API is switched off. */
function isSuspension(res, text) {
  return (res.headers.get("x-render-routing") || "").startsWith("suspend")
    || (res.status === 503 && /suspended by its owner/i.test(text));
}

export function createApiStatus() {
  let phase = "checking"; // checking | waking | ready | offline | unreachable
  let contacts = 0; // times the API has proved it is up
  let lastContactAt = 0;
  let running = null;
  const listeners = new Set();

  const set = (next) => {
    if (next !== phase) {
      phase = next;
      listeners.forEach((notify) => notify());
    }
    return phase;
  };

  const contact = () => {
    contacts += 1;
    lastContactAt = Date.now();
  };

  /** One question to the API, abandoned after timeoutMs. The answer is the
   * API's own word ("ready" or "paused"), the host's ("suspended"), some other
   * response ("error"), or nothing at all ("silent"). */
  async function ask(timeoutMs) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const res = await fetch("/health", {
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: abort.signal,
      });
      const text = await res.text();
      if (isSuspension(res, text)) return "suspended";
      if (!res.ok) return "error";
      let body = null;
      try { body = JSON.parse(text); } catch { /* not the API talking */ }
      if (body?.status !== "ok") return "error";
      return body.paused ? "paused" : "ready";
    } catch {
      return "silent";
    } finally {
      clearTimeout(timer);
    }
  }

  async function run() {
    const startedAt = Date.now();
    const left = () => GIVE_UP_AFTER_MS - (Date.now() - startedAt);
    for (;;) {
      const before = contacts;
      // Connected but still waiting after a moment: the host is booting.
      const slow = setTimeout(() => { if (contacts === before) set("waking"); }, WAKING_AFTER_MS);
      const answer = await ask(left());
      clearTimeout(slow);
      if (answer === "ready") contact();
      // A request that worked while the question was out is fresher news.
      if (contacts !== before) return set("ready");
      if (answer === "paused" || answer === "suspended") return set("offline");
      // Anything else may be a host that is still starting, or a connection
      // that will come back, so keep asking for as long as there is room for
      // a pause and a fair try.
      const silent = answer === "silent";
      if (left() < 2 * RETRY_DELAY_MS) return set(silent ? "unreachable" : "offline");
      set(silent ? "unreachable" : "waking");
      await pause(RETRY_DELAY_MS);
      if (contacts !== before) return set("ready");
    }
  }

  /** Ask the API how it is. Callers that overlap share one check. */
  function check() {
    running ??= run().finally(() => { running = null; });
    return running;
  }

  return {
    get: () => phase,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    check,
    /** Look again unless the API is known to be up and was heard from lately:
     * a notice should not outlive its cause, and a quiet host may have dozed off. */
    checkIfUnsure() {
      if (phase !== "ready" || Date.now() - lastContactAt >= STALE_AFTER_MS) check();
    },
    /** A request just worked. Nothing proves the API is up better than that. */
    noteSuccess() {
      contact();
      set("ready");
    },
    /** A request just failed, so find out whether the API is still there. */
    noteFailure() {
      return check();
    },
  };
}

/** The one tracker the app shares. */
export const apiStatus = createApiStatus();

/** What the main view should be in a given phase: the app itself ("live"),
 * nothing yet ("loading"), the full-screen notice, or, when a saved chat is on
 * screen, that chat left readable but not continuable ("readonly"). */
export function viewFor(phase, hasMessages) {
  if (phase === "checking") return "loading";
  if (phase !== "offline" && phase !== "unreachable") return "live";
  return hasMessages ? "readonly" : "notice";
}
