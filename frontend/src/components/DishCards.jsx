import { Steps } from "./Bits.jsx";

const facts = (...parts) => parts.filter(Boolean).join(" · ");

/** A menu of dish ideas. Tapping one asks Berry for its recipe. */
export function DishCards({ dishes, onPick }) {
  return (
    <div className="dishes under">
      {dishes.map((d) => (
        <button key={d.id || d.name} type="button" className="dish" disabled={!onPick} onClick={() => onPick?.(d)}>
          <span className="meta">
            {facts(d.cuisine, d.minutes ? `${d.minutes} min` : "", d.serves ? `serves ${d.serves}` : "", d.difficulty)}
          </span>
          <b>{d.name}</b>
          {d.have?.length > 0 && <small>Uses your {d.have.join(", ")}</small>}
          {d.nice_to_add?.length > 0 && <small>Nice to add: {d.nice_to_add.join(", ")}</small>}
        </button>
      ))}
    </div>
  );
}

export function RecipeCard({ recipe }) {
  return (
    <article className="card under">
      <span className="meta">
        {facts(recipe.cuisine, recipe.minutes ? `${recipe.minutes} min` : "", recipe.serves ? `serves ${recipe.serves}` : "")}
      </span>
      <h3>{recipe.name}</h3>
      {recipe.ingredients?.length > 0 && (
        <ul className="ingredients">
          {recipe.ingredients.map((ingredient, i) => (
            <li key={i}><b>{ingredient.amount}</b><span>{ingredient.item}</span></li>
          ))}
        </ul>
      )}
      <Steps steps={recipe.steps} />
    </article>
  );
}
