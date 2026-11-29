import "@fontsource-variable/bricolage-grotesque";
import "./index.css";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import { makeThumb } from "./image.js";
import { migrateLegacyChats } from "./storage.js";

// Chats saved by the first version keep their words and gain thumbnails. Safe on every start.
migrateLegacyChats(makeThumb).catch(() => {});

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
