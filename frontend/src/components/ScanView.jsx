import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Berry, { BerryAvatar } from "../berry.jsx";
import { greeting } from "../greeting.js";
import { IconCamera, IconClose, IconGlobe, IconImage, IconScan, IconStop } from "../icons.jsx";
import { dataUrlOf, prepareImage } from "../image.js";
import { scanStore } from "../scans.js";
import { Caution, IconButton, Waiting } from "./Bits.jsx";
import ResultCard from "./ResultCard.jsx";

const MODES = [
  { id: "auto", label: "Anything" },
  { id: "document", label: "Explain" },
  { id: "fixit", label: "Fix it" },
  { id: "nutrition", label: "Nutrition" },
  { id: "translate", label: "Translate" },
];

// [seconds waited, what to say]. Each line is true whenever it is on screen.
const WAITING = {
  plain: [[0, "Reading your photo"], [8, "Still working on it"], [25, "Detailed photos can take up to a minute"]],
  web: [[0, "Reading your photo"], [6, "Checking the web takes a little longer"], [30, "Still reading what the search found"]],
};

/** The scan tab. The photo, the mode and the scan in flight live in the scan
 * store, so they survive a visit to another tab. */
export default function ScanView({ active, webDefault }) {
  const scan = useSyncExternalStore(scanStore.subscribe, scanStore.getSnapshot);
  const [dragging, setDragging] = useState(false);
  const [imageError, setImageError] = useState("");
  const cameraRef = useRef(null);
  const libraryRef = useRef(null);
  const resultRef = useRef(null);
  const since = useMemo(() => Date.now(), [scan.busy]);
  const hello = greeting("scan");

  useEffect(() => { scanStore.setWebSearch(webDefault); }, [webDefault]);

  const load = async (file) => {
    if (!file) return;
    setImageError("");
    try {
      scanStore.setImage(await prepareImage(file));
    } catch (err) {
      setImageError(err.message);
    }
  };

  // A pasted screenshot belongs to the tab on screen, not to every tab.
  useEffect(() => {
    if (!active) return undefined;
    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      load(item.getAsFile());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active]);

  // The answer arrives below the photo; bring it into view.
  useEffect(() => {
    if (!scan.result || !active) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resultRef.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  }, [scan.result, active]); // also when they come back to the tab an answer arrived in

  const picked = (e) => { load(e.target.files?.[0]); e.target.value = ""; };

  return (
    <>
      <div className="scanner">
        <div className="hello">
          <span className="kicker">{hello.kicker}</span>
          <h1>{hello.title}</h1>
        </div>
        <div className="modes" role="group" aria-label="Kind of help">
          {MODES.map((m) => (
            <button key={m.id} type="button" className="chip" aria-pressed={scan.mode === m.id}
              onClick={() => scanStore.setMode(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className={`finder ${dragging ? "dragging" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file?.type.startsWith("image/")) load(file);
          }}>
          <i className="tick" /><i className="tick" /><i className="tick" /><i className="tick" />
          {scan.image ? (
            <>
              <img src={dataUrlOf(scan.image)} alt="Your photo" />
              {scan.busy
                ? <span className="sweep" />
                : <IconButton label="Remove photo" onClick={() => scanStore.setImage(null)}><IconClose /></IconButton>}
            </>
          ) : (
            <>
              <Berry size={92} />
              <h2>Point me at it</h2>
              <p>A bill, an error code, a label, a sign. Add a photo, drop one here, or paste a screenshot.</p>
              <div className="actions">
                <button type="button" className="btn primary touch-only" onClick={() => cameraRef.current?.click()}>
                  <IconCamera size={20} />Take a photo
                </button>
                <button type="button" className="btn" onClick={() => libraryRef.current?.click()}>
                  <IconImage size={20} />Choose a photo
                </button>
              </div>
            </>
          )}
        </div>
        {imageError && <div role="alert"><Caution>{imageError}</Caution></div>}
        {scan.busy && (
          <div className="row">
            <BerryAvatar mood="thinking" />
            <div className="bubble bot"><Waiting since={since} lines={scan.webSearch ? WAITING.web : WAITING.plain} /></div>
          </div>
        )}
        {scan.error && !scan.busy && (
          <div className="problem" role="alert">
            <span>{scan.error}</span>
            <button type="button" className="chip" onClick={() => scanStore.scan()}>Try again</button>
          </div>
        )}
        <div ref={resultRef} aria-live="polite">
          {scan.result && <ResultCard result={scan.result} />}
        </div>
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); scanStore.scan(); }}>
        <IconButton label="Choose a photo" onClick={() => libraryRef.current?.click()}><IconImage /></IconButton>
        <textarea rows={1} value={scan.note} maxLength={500} enterKeyHint="go"
          aria-label="A question about the photo (optional)" placeholder="Add a question (optional)"
          onChange={(e) => scanStore.setNote(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); scanStore.scan(); } }} />
        <IconButton label="Search online" pressed={scan.webSearch} onClick={() => scanStore.setWebSearch(!scan.webSearch)}>
          <IconGlobe />
        </IconButton>
        {scan.busy ? (
          <button type="button" className="send stop" aria-label="Stop" title="Stop" onClick={() => scanStore.cancel()}>
            <IconStop />
          </button>
        ) : (
          <button type="submit" className="send" aria-label="Scan this photo" title="Scan this photo" disabled={!scan.image}>
            <IconScan />
          </button>
        )}
      </form>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={picked} />
      <input ref={libraryRef} type="file" accept="image/*" hidden onChange={picked} />
    </>
  );
}
