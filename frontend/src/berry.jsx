/** Berry, the LifeLens mascot: a small floating robot with a visor for a face
 * and a lens on its chest. mood: default | delighted | thinking | asleep.
 * gear "chef" puts the hat on, for the Cook tab. The blue comes from the theme. */

const VISOR = "#05070D";
const GLOW = "#C7D8FF";
const HAND = "#5C82FF";

function Face({ mood }) {
  const line = { stroke: GLOW, fill: "none", strokeLinecap: "round" };
  if (mood === "delighted") {
    return (
      <>
        <path d="M75 109q8-13 16 0M109 109q8-13 16 0" {...line} strokeWidth="5.5" />
        <path d="M90 118q10 9 20 0" {...line} strokeWidth="3.5" />
      </>
    );
  }
  if (mood === "asleep") {
    return (
      <>
        <path d="M76 106h14M110 106h14" {...line} strokeWidth="5" opacity=".75" />
        <g className="zz" stroke="var(--blue-ink)" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M150 54h14l-14 14h14" strokeWidth="4.5" />
          <path d="M172 32h9l-9 9h9" strokeWidth="3.5" />
        </g>
      </>
    );
  }
  if (mood === "thinking") {
    return (
      <>
        <circle className="beye" cx="83" cy="104" r="6.5" fill={GLOW} />
        <circle className="beye" cx="117" cy="104" r="6.5" fill={GLOW} />
      </>
    );
  }
  return (
    <>
      <rect className="beye" x="77" y="92" width="12" height="24" rx="6" fill={GLOW} />
      <rect className="beye" x="111" y="92" width="12" height="24" rx="6" fill={GLOW} />
      <path d="M92 122q8 5 16 0" {...line} strokeWidth="3" />
    </>
  );
}

export default function Berry({ mood = "default", size = 120, gear = "none" }) {
  return (
    <svg className={`berry ${mood === "thinking" ? "think" : ""}`} width={size} height={size}
      viewBox="0 0 200 200" role="img" aria-label={mood === "asleep" ? "Berry, asleep" : "Berry"}>
      <ellipse cx="100" cy="187" rx="38" ry="6" fill="var(--blue)" opacity=".28" />
      {gear !== "chef" && (
        <>
          <path d="M100 52V34" stroke="var(--blue)" strokeWidth="6" strokeLinecap="round" />
          <circle cx="100" cy="27" r="8" fill={GLOW} stroke="var(--blue)" strokeWidth="3" />
        </>
      )}
      <circle cx="30" cy="124" r="12" fill={HAND} />
      <circle cx="170" cy="124" r="12" fill={HAND} />
      <rect x="40" y="50" width="120" height="122" rx="56" fill="var(--blue)" />
      {gear === "chef" && (
        <g fill="#FFFFFF" stroke="var(--edge)" strokeWidth="2.5">
          <circle cx="78" cy="36" r="15" />
          <circle cx="122" cy="36" r="15" />
          <circle cx="100" cy="28" r="18" />
          <rect x="68" y="38" width="64" height="20" rx="7" />
        </g>
      )}
      <rect x="56" y="78" width="88" height="54" rx="27" fill={VISOR} />
      <Face mood={mood} />
      <circle cx="100" cy="152" r="9" fill={VISOR} stroke={GLOW} strokeWidth="2.5" />
      <circle cx="97" cy="149" r="2.2" fill={GLOW} />
    </svg>
  );
}

export function BerryAvatar({ mood = "default", gear = "none" }) {
  return (
    <span className="avatar">
      <Berry mood={mood} gear={gear} size={30} />
    </span>
  );
}
