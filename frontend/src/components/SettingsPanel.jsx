import { chatStore } from "../chats.js";
import { Sheet } from "./Bits.jsx";

const THEMES = [["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]];

function Switch({ on, labelledBy, onChange }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} aria-labelledby={labelledBy}
      onClick={() => onChange(!on)} />
  );
}

export default function SettingsPanel({ settings, onChange, onClose }) {
  const clear = (close) => {
    if (!window.confirm("Delete all saved chats on this device?")) return;
    chatStore.clearAll();
    close();
  };
  return (
    <Sheet title="Settings" onClose={onClose}>
      {(close) => (
        <>
      <div className="set">
        <span>Theme</span>
        <span className="seg" role="group" aria-label="Theme">
          {THEMES.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={settings.theme === id} onClick={() => onChange({ theme: id })}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <div className="set">
        <span id="set-web">Search online by default<small>Slower, and better for prices, rules and news</small></span>
        <Switch on={settings.webSearchDefault} labelledBy="set-web" onChange={(on) => onChange({ webSearchDefault: on })} />
      </div>
      <div className="set">
        <span id="set-tips">Berry says hello in each chat</span>
        <Switch on={settings.tipsOnStart} labelledBy="set-tips" onChange={(on) => onChange({ tipsOnStart: on })} />
      </div>
      <div className="set">
        <span>Saved chats<small>Kept only on this device</small></span>
        <button type="button" className="chip danger" onClick={() => clear(close)}>Delete all</button>
      </div>
        </>
      )}
    </Sheet>
  );
}
