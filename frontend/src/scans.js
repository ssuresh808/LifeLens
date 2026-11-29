/** The scan store: the photo, the mode, and the one scan that may be running.
 * No React in here; a component reads it with
 * useSyncExternalStore(scanStore.subscribe, scanStore.getSnapshot).
 *
 * A result is only ever shown for the request that is still the latest. A new
 * photo or a new mode cancels the scan in flight, so an old answer cannot turn
 * up under a different picture. */
import { scanImage as apiScanImage } from "./api.js";

const FALLBACK_ERROR = "Couldn't read the result. Try again?";

const START = { mode: "auto", image: null, note: "", webSearch: false, busy: false, result: null, error: "" };

/** scanImage(scan, {signal}) -> Promise<result>. */
export function createScanStore({ scanImage }) {
  let state = START;
  let running = null; // { controller } of the scan whose answer is still wanted
  const listeners = new Set();

  /** Apply a patch; nothing changes (and nobody is told) if it changes nothing. */
  const update = (patch) => {
    if (Object.keys(patch).every((k) => Object.is(state[k], patch[k]))) return;
    state = { ...state, ...patch };
    listeners.forEach((notify) => notify());
  };

  /** Drop the running scan, if any, and ask the network to stop. */
  const stop = () => {
    if (!running) return false;
    const { controller } = running;
    running = null;
    controller.abort();
    return true;
  };

  function scan() {
    const { image, mode, note, webSearch } = state;
    if (!image?.base64 || running) return;
    const controller = new AbortController();
    const token = { controller };
    running = token;
    update({ busy: true, error: "", result: null });

    scanImage(
      { mode, mediaType: image.mediaType, base64: image.base64, note: note.trim(), webSearch },
      { signal: controller.signal },
    ).then(
      (parsed) => {
        if (running !== token) return;
        running = null;
        update({ busy: false, result: { ...parsed, sources: Array.isArray(parsed.sources) ? parsed.sources : [] } });
      },
      (err) => {
        if (running !== token || err?.name === "AbortError") return;
        running = null;
        update({ busy: false, error: err?.message || FALLBACK_ERROR });
      },
    );
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => state,

    setMode(mode) {
      if (mode === state.mode) return;
      stop();
      update({ mode, busy: false });
    },
    setImage(image) {
      stop();
      update({ image, busy: false, result: null, error: "" });
    },
    setNote: (note) => update({ note }),
    setWebSearch: (webSearch) => update({ webSearch }),

    scan,
    /** Stop the scan in flight. The photo stays, and no error is shown. */
    cancel() {
      if (stop()) update({ busy: false });
    },
    /** Back to an empty viewfinder. The mode and web search choice stay. */
    reset() {
      stop();
      update({ image: null, note: "", busy: false, result: null, error: "" });
    },
  };
}

/** The store the app shares, over the real API client. */
export const scanStore = createScanStore({ scanImage: apiScanImage });
