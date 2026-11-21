/** Can the backend take a request right now? One GET /health answers it. */

export const WAKING_AFTER_MS = 1500; // a check still unanswered by now means the host is booting
export const GIVE_UP_AFTER_MS = 90_000; // cold starts run 30 to 60 s; past this, stop waiting
export const RETRY_DELAY_MS = 2000; // pause between questions while the host boots
export const STALE_AFTER_MS = 10 * 60_000; // free hosts doze off after about 15 idle minutes

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createApiStatus() {
  let phase = "checking"; // checking | waking | ready | offline | unreachable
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

  /** One question to the API, abandoned after timeoutMs. Only a 200 carrying
   * the health contract counts as the API speaking for itself. */
  async function ask(timeoutMs) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const res = await fetch("/health", { cache: "no-store", signal: abort.signal });
      if (!res.ok) return "offline";
      const body = await res.json().catch(() => null);
      if (body?.status !== "ok") return "offline";
      return body.paused ? "paused" : "ready";
    } catch {
      return "unreachable";
    } finally {
      clearTimeout(timer);
    }
  }

  async function run() {
    const startedAt = Date.now();
    const waited = () => Date.now() - startedAt;
    const slow = setTimeout(() => set("waking"), WAKING_AFTER_MS);
    try {
      for (;;) {
        const answer = await ask(GIVE_UP_AFTER_MS - waited());
        if (answer === "ready") {
          lastContactAt = Date.now();
          return set("ready");
        }
        if (answer === "paused") return set("offline");
        // An error page or silence. Believe it when it comes back fast (a
        // suspended host answers in milliseconds). A slow failure usually
        // means a proxy gave up on a host that is still booting, so ask again
        // for as long as there is room for a pause and a fair try.
        const left = GIVE_UP_AFTER_MS - waited();
        if (waited() < WAKING_AFTER_MS || left < 2 * RETRY_DELAY_MS) return set(answer);
        await pause(RETRY_DELAY_MS);
      }
    } finally {
      clearTimeout(slow);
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
    /** Look again if the API has not been heard from in a while: it may have dozed off. */
    checkIfStale() {
      if (Date.now() - lastContactAt >= STALE_AFTER_MS) check();
    },
    /** A request just worked, which is as good as a health check. */
    noteSuccess() {
      lastContactAt = Date.now();
    },
    /** A request just failed, so find out whether the API is still there. */
    noteFailure() {
      check();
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
