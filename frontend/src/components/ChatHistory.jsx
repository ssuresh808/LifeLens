import { useSyncExternalStore } from "react";
import { chatStore } from "../chats.js";
import { IconAsk, IconCook, IconPlus, IconTrash } from "../icons.jsx";
import { listChats, subscribeChats } from "../storage.js";
import { IconButton, Sheet } from "./Bits.jsx";

function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 604800) return `${Math.round(s / 86400)}d`;
  return `${Math.round(s / 604800)}w`;
}

/** The saved conversations, newest first. Reads the store directly, so it is
 * current the moment a chat is saved or deleted, in this tab or another. */
export function ChatList({ onOpen, onNew }) {
  const chats = useSyncExternalStore(subscribeChats, listChats);
  return (
    <>
      <button type="button" className="newchat" onClick={onNew}><IconPlus size={18} />New chat</button>
      <h3 className="label">Recent chats</h3>
      {chats.length === 0 && <p className="empty">Nothing saved yet.</p>}
      {chats.map((c) => {
        const title = c.title || "New chat";
        return (
          <div key={c.id} className="hist">
            <button type="button" className="hist-open" onClick={() => onOpen(c)}>
              {c.tab === "cook" ? <IconCook size={18} /> : <IconAsk size={18} />}
              <span className="t">{title}</span>
              <span className="d">{ago(c.updatedAt)}</span>
            </button>
            <IconButton label={`Delete chat: ${title}`} onClick={() => chatStore.removeChat(c.id)}>
              <IconTrash size={18} />
            </IconButton>
          </div>
        );
      })}
    </>
  );
}

export function HistorySheet({ onOpen, onNew, onClose }) {
  return (
    <Sheet title="Chats" onClose={onClose}>
      {(close) => <ChatList onOpen={(c) => { onOpen(c); close(); }} onNew={() => { onNew(); close(); }} />}
    </Sheet>
  );
}
