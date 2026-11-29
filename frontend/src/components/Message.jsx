import { BerryAvatar } from "../berry.jsx";
import { IconTarget } from "../icons.jsx";
import { Caution, Sources, Steps } from "./Bits.jsx";
import { DishCards, RecipeCard } from "./DishCards.jsx";

/** One turn of a conversation: the visitor's words, or Berry's ChatReply. This
 * is the only place a ChatReply is drawn. */
export default function Message({ m, gear, onChip, onPickDish }) {
  if (m.role === "user") {
    return (
      <div className="bubble me">
        {m.image && <img src={m.image.thumb || m.image.dataUrl} alt="Photo you sent" />}
        {m.text && <p className="said">{m.text}</p>}
      </div>
    );
  }
  const r = m.reply;
  if (!r) return null; // a message stored without its reply: skip it, keep the rest
  return (
    <>
      <div className="row">
        <BerryAvatar mood={r.dishes?.length || r.recipe ? "delighted" : "default"} gear={gear} />
        <div className="bubble bot">
          <p className="said">{r.message}</p>
          <Steps steps={r.steps} />
          <Caution>{r.caution}</Caution>
          {r.goal && (
            <p className="callout goal">
              <IconTarget size={20} />
              <span><span className="sr">Finish line: </span>{r.goal}</span>
            </p>
          )}
          <Sources sources={r.sources} />
        </div>
      </div>
      {r.dishes?.length > 0 && <DishCards dishes={r.dishes} onPick={onPickDish} />}
      {r.recipe && <RecipeCard recipe={r.recipe} />}
      {onChip && r.chips?.length > 0 && (
        <div className="chips under">
          {r.chips.map((chip, i) => (
            <button key={i} type="button" className="chip" onClick={() => onChip(chip)}>{chip}</button>
          ))}
        </div>
      )}
    </>
  );
}
