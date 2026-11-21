import { useState } from "react";
import Berry from "../berry.jsx";
import { DEMO_VIDEO_URL, REPO_URL } from "../config.js";
import { apiStatus } from "../status.js";

// "offline": the API was switched off on purpose, or its host answered with an
// error page. "unreachable": nothing answered at all, which more often points
// at the visitor's connection than at the server.
const COPY = {
  offline: {
    title: "The live demo is offline",
    body: "The hosted AI behind Berry is switched off right now, so scans and chats won't work here.",
    strip: "The live demo is offline, so Berry can't reply. Saved chats stay readable.",
    retry: "Check again",
  },
  unreachable: {
    title: "Can't reach the server",
    body: "Nothing answered. Check your connection, then try again.",
    strip: "Can't reach the server, so Berry can't reply.",
    retry: "Try again",
  },
};

// The tracker may already be retrying quietly for a couple of minutes; the
// button only needs to show that the press was heard.
const BUSY_FOR_MS = 3000;

function RetryButton({ className, children }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    await Promise.race([apiStatus.check(), new Promise((resolve) => setTimeout(resolve, BUSY_FOR_MS))]);
    setBusy(false);
  };
  return (
    <button className={className} onClick={retry} disabled={busy}>
      {busy ? "Checking…" : children}
    </button>
  );
}

/** Takes over the main view while the API is down. */
export function DemoNotice({ status, variant, hasSaved = false }) {
  const copy = COPY[status];
  const offline = status === "offline";
  return (
    <section className="notice" aria-labelledby="notice-title">
      <Berry variant={variant} mood={offline ? "asleep" : "default"} size={104} />
      <h2 id="notice-title">{copy.title}</h2>
      <p>{copy.body}</p>
      {hasSaved && <p>Your saved chats are still here. Open one from the history to read it.</p>}
      <div className="notice-actions">
        {offline && DEMO_VIDEO_URL && (
          <a className="btn solid" href={DEMO_VIDEO_URL} target="_blank" rel="noreferrer">
            ▶ Watch the demo video
          </a>
        )}
        {offline && (
          <a className="btn line" href={REPO_URL} target="_blank" rel="noreferrer">
            View the source on GitHub ↗
          </a>
        )}
        <RetryButton className={offline ? "linkbtn" : "btn solid"}>{copy.retry}</RetryButton>
      </div>
    </section>
  );
}

/** Sits above the app while the host boots from a cold start. */
export function WakingBanner() {
  return (
    <div className="wakebar" role="status">
      <span className="dots" aria-hidden="true"><span /><span /><span /></span>
      <span>Waking the server, about 30 seconds. Free hosting sleeps when idle.</span>
    </div>
  );
}

/** Stands in for the chat input when a saved chat is open and the API is down. */
export function OfflineStrip({ status }) {
  const copy = COPY[status];
  return (
    <div className="offbar" role="status">
      <span>{copy.strip}</span>
      <RetryButton className="chip">{copy.retry}</RetryButton>
    </div>
  );
}
