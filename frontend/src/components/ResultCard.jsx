import { IconEye, IconRetake } from "../icons.jsx";
import { Caution, Sources, Steps } from "./Bits.jsx";

const LEVELS = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };

/** A scan's answer. This is the only place a ScanResult is drawn.
 * Confidence is shown as filled bars plus words, so it never depends on colour. */
export default function ResultCard({ result }) {
  const level = LEVELS[result.confidence] ? result.confidence : "medium";
  const seen = result.observed?.length > 0 || result.unclear?.length > 0;
  return (
    <article className="card result">
      <header>
        <span className="meta">{result.category}</span>
        <span className="conf" data-level={level}>
          <span className="bars" aria-hidden="true"><i /><i /><i /></span>
          {LEVELS[level]}
        </span>
      </header>
      <h2>{result.title}</h2>
      <p className="lede">{result.summary}</p>
      {result.retake && (
        <p className="callout">
          <IconRetake size={20} />
          <span><span className="sr">For a better answer: </span>{result.retake}</span>
        </p>
      )}
      <Steps steps={result.steps} />
      {result.warnings?.map((warning, i) => <Caution key={i}>{warning}</Caution>)}
      <Sources sources={result.sources} />
      {result.followUp?.length > 0 && (
        <div className="next">
          <span className="meta">Next</span>
          {result.followUp.map((item, i) => <span key={i}>{item}</span>)}
        </div>
      )}
      {seen && (
        <details className="seen">
          <summary><IconEye size={18} />What I read in your photo</summary>
          {result.observed?.length > 0 && <ul>{result.observed.map((item, i) => <li key={i}>{item}</li>)}</ul>}
          {result.unclear?.length > 0 && (
            <>
              <h4>Could not make out</h4>
              <ul>{result.unclear.map((item, i) => <li key={i}>{item}</li>)}</ul>
            </>
          )}
        </details>
      )}
    </article>
  );
}
