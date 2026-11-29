import { useEffect, useRef, useState } from "react";
import { BerryAvatar } from "../berry.jsx";
import { chatStore } from "../chats.js";
import { greeting } from "../greeting.js";
import { IconCamera, IconClose, IconGlobe, IconSend, IconStop } from "../icons.jsx";
import { prepareImage } from "../image.js";
import { Caution, IconButton, Waiting } from "./Bits.jsx";
import Message from "./Message.jsx";
import { OfflineStrip } from "./StatusNotice.jsx";

const OPENERS = {
  cook: "Hey, I'm Berry. What's in your kitchen? Type your ingredients, or add a photo of your fridge.",
  ask: "Hi, I'm Berry. Ask me anything: paperwork, plans, repairs, decisions. Add a photo if it helps.",
};

// Tappable meal preferences (cook tab). Selecting one highlights it; nothing is
// typed into the box. The choice rides along with the next message as a note.
const COOK_PREFS = {
  time: [
    { id: "quick", label: "Quick, under 30 min", note: "a quick meal, under 30 minutes" },
    { id: "slow", label: "No rush", note: "no rush, happy to take our time" },
  ],
  serves: [
    { id: "solo", label: "Just me", note: "cooking for one" },
    { id: "two", label: "For two", note: "cooking for two" },
    { id: "family", label: "Family", note: "cooking for the family, four or more" },
  ],
};

// [seconds waited, what to say]. Each line is true whenever it is on screen.
const WAITING = {
  plain: [[0, "Berry is thinking"], [8, "Still working on it"], [25, "Long answers can take up to a minute"]],
  web: [[0, "Berry is thinking"], [6, "Checking the web takes a little longer"], [30, "Still reading what the search found"]],
};

/** One conversation. The chat itself, and whether a reply is on its way, live
 * in the chat store; this holds only what is being typed.
 * apiDown: "offline" | "unreachable" while the API can't take requests, else
 * null. The conversation stays readable; everything that would send is off. */
export default function ChatView({ tab, chat, pending, error, saveFailed, active, webDefault, tipsOnStart = true, apiDown = null }) {
  const [input, setInput] = useState("");
  const [image, setImage] = useState(null);
  const [imageError, setImageError] = useState("");
  const [web, setWeb] = useState(webDefault);
  const [prefs, setPrefs] = useState({ time: null, serves: null });
  const fileRef = useRef(null);
  const endRef = useRef(null);
  const boxRef = useRef(null);
  const busy = Boolean(pending);
  const gear = tab === "cook" ? "chef" : "none";
  const hello = greeting(tab);

  useEffect(() => { setWeb(webDefault); }, [webDefault]);
  useEffect(() => {
    if (active) endRef.current?.scrollIntoView({ block: "end" });
  }, [active, chat.messages.length, busy, error]);

  const attach = async (file) => {
    if (!file) return;
    setImageError("");
    try {
      setImage(await prepareImage(file));
    } catch (err) {
      setImageError(err.message);
    }
  };

  // A pasted screenshot belongs to the tab on screen, not to every tab.
  useEffect(() => {
    if (!active || apiDown) return undefined;
    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      attach(item.getAsFile());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, apiDown]);

  // Grow the box with its content instead of scrolling inside one line.
  const grow = () => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
  };

  const picked = tab === "cook"
    ? Object.entries(COOK_PREFS).map(([group, options]) => options.find((o) => o.id === prefs[group])).filter(Boolean)
    : [];
  const canSend = Boolean(input.trim() || image || picked.length);

  const send = (text) => {
    if (busy || apiDown) return;
    const typed = (text ?? input).trim();
    // Tapping the chips alone still shows something human in the conversation.
    const shown = typed || (image ? "" : picked.map((o) => o.label).join(" · "));
    if (!shown && !image) return;
    const context = picked.length
      ? `[Meal preferences selected in the app: ${picked.map((o) => o.note).join("; ")}]`
      : "";
    chatStore.send(tab, { text: shown, image, webSearch: web, context });
    setInput("");
    setImage(null);
    setImageError("");
    if (boxRef.current) boxRef.current.style.height = "auto";
  };

  const last = chat.messages.length - 1;
  const idle = !busy && !apiDown;

  return (
    <>
      <div className="thread" role="log" aria-label={`Conversation with Berry: ${tab === "cook" ? "cooking" : "questions"}`}>
        <div className="hello">
          <span className="kicker">{hello.kicker}</span>
          <h1>{hello.title}</h1>
        </div>
        {tipsOnStart && !apiDown && (
          <div className="row">
            <BerryAvatar gear={gear} />
            <div className="bubble bot"><p className="said">{OPENERS[tab]}</p></div>
          </div>
        )}
        {tab === "cook" && !apiDown && (
          <div className="chips under" role="group" aria-label="Meal preferences">
            {Object.entries(COOK_PREFS).map(([group, options]) =>
              options.map((o) => (
                <button key={o.id} type="button" className="chip" aria-pressed={prefs[group] === o.id}
                  onClick={() => setPrefs((p) => ({ ...p, [group]: p[group] === o.id ? null : o.id }))}>
                  {o.label}
                </button>
              ))
            )}
          </div>
        )}
        {chat.messages.map((m, i) => (
          <Message key={i} m={m} gear={gear}
            onChip={idle && i === last ? send : undefined}
            onPickDish={idle ? (dish) => send(`Full recipe for ${dish.name}, please.`) : undefined} />
        ))}
        {busy && (
          <div className="row">
            <BerryAvatar mood="thinking" gear={gear} />
            <div className="bubble bot"><Waiting since={pending.startedAt} lines={web ? WAITING.web : WAITING.plain} /></div>
          </div>
        )}
        {error && idle && (
          <div className="problem" role="alert">
            <span>{error}</span>
            <button type="button" className="chip" onClick={() => chatStore.retry(tab, { webSearch: web })}>Try again</button>
          </div>
        )}
        {saveFailed && (
          <p className="callout" role="status">
            <span />
            <span>This device's storage is full, so this chat is not being saved. Delete old chats to make room.</span>
          </p>
        )}
        {imageError && <div role="alert"><Caution>{imageError}</Caution></div>}
        <div ref={endRef} />
      </div>
      {apiDown ? <OfflineStrip status={apiDown} /> : (
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <IconButton label="Add a photo" onClick={() => fileRef.current?.click()}><IconCamera /></IconButton>
          {image && (
            <span className="attached">
              <img src={image.thumb} alt="Photo to send" />
              <button type="button" aria-label="Remove photo" onClick={() => setImage(null)}><IconClose size={14} /></button>
            </span>
          )}
          <textarea ref={boxRef} rows={1} value={input} maxLength={4000} enterKeyHint="send"
            aria-label={tab === "cook" ? "Your ingredients, or a message to Berry" : "Your question for Berry"}
            placeholder={tab === "cook" ? "List your ingredients" : "Ask Berry anything"}
            onChange={(e) => { setInput(e.target.value); grow(); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <IconButton label="Search online" pressed={web} onClick={() => setWeb((on) => !on)}><IconGlobe /></IconButton>
          {busy ? (
            <button type="button" className="send stop" aria-label="Stop" title="Stop" onClick={() => chatStore.cancel(chat.id)}>
              <IconStop />
            </button>
          ) : (
            <button type="submit" className="send" aria-label="Send" title="Send" disabled={!canSend}><IconSend /></button>
          )}
        </form>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden
        onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
    </>
  );
}
