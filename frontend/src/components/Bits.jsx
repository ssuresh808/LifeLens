import { useEffect, useRef, useState } from "react";
import { IconAlert, IconClose, IconLink } from "../icons.jsx";

/** A round button that is only an icon. `label` is its name for everyone who
 * cannot see the icon. */
export function IconButton({ label, pressed, className = "iconbtn", children, ...rest }) {
  return (
    <button type="button" className={className} aria-label={label} title={label} aria-pressed={pressed} {...rest}>
      {children}
    </button>
  );
}

export function Steps({ steps }) {
  if (!steps?.length) return null;
  return <ol className="steps">{steps.map((step, i) => <li key={i}><span>{step}</span></li>)}</ol>;
}

/** A safety note. Amber is used nowhere else, so it means one thing. */
export function Caution({ children }) {
  if (!children) return null;
  return (
    <p className="callout warn">
      <IconAlert size={20} />
      <span><span className="sr">Caution: </span>{children}</span>
    </p>
  );
}

/** Links to the pages an answer relied on. Anything that is not a web address
 * is shown as plain words, never as a link. */
export function Sources({ sources }) {
  if (!sources?.length) return null;
  return (
    <p className="sources">
      {sources.map((source, i) =>
        /^https?:\/\//i.test(source.url) ? (
          <a key={i} href={source.url} target="_blank" rel="noreferrer">
            {source.title || source.url}<IconLink size={14} /><span className="sr"> (opens in a new tab)</span>
          </a>
        ) : (
          <span key={i}>{source.title || source.url}</span>
        )
      )}
    </p>
  );
}

/** What to say while an answer is on its way. The words change with how long
 * it has really been, and each line is true whenever it is shown. */
export function Waiting({ since, lines }) {
  const [elapsed, setElapsed] = useState(() => Date.now() - since);
  useEffect(() => {
    const tick = setInterval(() => setElapsed(Date.now() - since), 1000);
    return () => clearInterval(tick);
  }, [since]);
  const line = [...lines].reverse().find(([after]) => elapsed >= after * 1000) || lines[0];
  return (
    <span className="waiting" role="status">
      <span className="dots" aria-hidden="true"><i /><i /><i /></span>
      {line[1]}
    </span>
  );
}

/** A modal sheet: rises from the bottom on a phone, sits centred on a laptop.
 * The browser's own dialog keeps focus inside it and closes it on Escape. */
export function Sheet({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <header>
        <h2>{title}</h2>
        <IconButton label="Close" onClick={() => ref.current.close()}><IconClose /></IconButton>
      </header>
      {children}
    </dialog>
  );
}
