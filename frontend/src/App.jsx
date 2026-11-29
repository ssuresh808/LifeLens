import { useEffect, useState, useSyncExternalStore } from "react";
import Berry from "./berry.jsx";
import { chatStore } from "./chats.js";
import { IconButton } from "./components/Bits.jsx";
import { ChatList, HistorySheet } from "./components/ChatHistory.jsx";
import ChatView from "./components/ChatView.jsx";
import ScanView from "./components/ScanView.jsx";
import SettingsPanel from "./components/SettingsPanel.jsx";
import { DemoNotice, WakingBanner } from "./components/StatusNotice.jsx";
import { IconAsk, IconCook, IconHistory, IconScan, IconSettings } from "./icons.jsx";
import { apiStatus, viewFor } from "./status.js";
import { getSettings, listChats, saveSettings, subscribeChats } from "./storage.js";

const DESKTOP = "(min-width: 900px)";
const DARK = "(prefers-color-scheme: dark)";
const TABS = {
  cook: { label: "Cook", Icon: IconCook },
  scan: { label: "Scan", Icon: IconScan },
  ask: { label: "Ask", Icon: IconAsk },
};

function useMedia(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const changed = (e) => setMatches(e.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [query]);
  return matches;
}

function Brand() {
  return (
    <span className="brand">
      <Berry size={32} />
      <span>Life<em>Lens</em></span>
    </span>
  );
}

export default function LifeLens() {
  const isDesktop = useMedia(DESKTOP);
  const systemDark = useMedia(DARK);
  const [settings, setSettings] = useState(getSettings);
  const [tab, setTab] = useState(() => (window.matchMedia(DESKTOP).matches ? "ask" : "cook"));
  const [sheet, setSheet] = useState(null); // "settings" | "history" | null
  const status = useSyncExternalStore(apiStatus.subscribe, apiStatus.get);
  const chats = useSyncExternalStore(chatStore.subscribe, chatStore.getSnapshot);
  const saved = useSyncExternalStore(subscribeChats, listChats);

  // Ask the API how it is before the visitor does; on a sleeping free-tier
  // host this is also the wake-up call. Ask again when they come back to the
  // tab or regain a connection, so a notice never outlives its cause.
  useEffect(() => {
    apiStatus.check();
    const look = () => { if (document.visibilityState === "visible") apiStatus.checkIfUnsure(); };
    window.addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("online", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  const dark = settings.theme === "dark" || (settings.theme === "auto" && systemDark);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    // The browser's own chrome follows the app's theme, not only the device's.
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute("content", dark ? "#000000" : "#FFFFFF");
    });
  }, [dark]);

  const order = isDesktop ? ["ask", "scan", "cook"] : ["cook", "scan", "ask"];
  const openChat = (chat) => { chatStore.openChat(chat); setTab(chat.tab); };
  const startNew = () => {
    const target = tab === "scan" ? "ask" : tab;
    chatStore.startNew(target);
    setTab(target);
  };

  // While the API is down a notice takes over, except that a conversation
  // already on screen stays readable. Every tab stays mounted behind it, so a
  // draft, a photo, or an answer on its way is still there afterwards.
  const viewOf = (id) => viewFor(status, id !== "scan" && chats.open[id].messages.length > 0);
  const notice = viewOf(tab) === "notice";

  return (
    <div className="app">
      <aside className="rail">
        <Brand />
        {order.map((id) => {
          const { label, Icon } = TABS[id];
          return (
            <button key={id} type="button" className="nav" aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}>
              <Icon /> {label}
            </button>
          );
        })}
        <div className="rail-chats"><ChatList onOpen={openChat} onNew={startNew} /></div>
        <button type="button" className="nav" onClick={() => setSheet("settings")}><IconSettings /> Settings</button>
      </aside>

      <header className="topbar">
        <Brand />
        <IconButton label="Chats" onClick={() => setSheet("history")}><IconHistory /></IconButton>
        <IconButton label="Settings" onClick={() => setSheet("settings")}><IconSettings /></IconButton>
      </header>

      <main className="main">
        {status === "waking" && <WakingBanner />}
        {notice && <DemoNotice status={status} hasSaved={saved.length > 0} />}
        {order.map((id) => {
          const active = tab === id && !notice;
          const chat = chats.open[id];
          return (
            <section key={id} className="pane" hidden={!active} aria-label={TABS[id].label}>
              {id === "scan" ? (
                <ScanView active={active} webDefault={settings.webSearchDefault} />
              ) : (
                <ChatView key={chat.id} tab={id} chat={chat} pending={chats.pending[chat.id]}
                  error={chats.errors[chat.id]} saveFailed={chats.saveFailed} active={active}
                  webDefault={settings.webSearchDefault} tipsOnStart={settings.tipsOnStart}
                  apiDown={viewOf(id) === "readonly" ? status : null} />
              )}
            </section>
          );
        })}
      </main>

      <nav className="tabbar" aria-label="Sections">
        {order.map((id) => {
          const { label, Icon } = TABS[id];
          return (
            <button key={id} type="button" className="tab" aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}>
              <span className="tab-ico"><Icon /></span>{label}
            </button>
          );
        })}
      </nav>

      {sheet === "settings" && (
        <SettingsPanel settings={settings} onChange={(patch) => setSettings(saveSettings(patch))}
          onClose={() => setSheet(null)} />
      )}
      {sheet === "history" && (
        <HistorySheet onOpen={openChat} onNew={startNew} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}
