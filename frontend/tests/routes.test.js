import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import viteConfig from "../vite.config.js";
import { scanImage, sendChat } from "../src/api.js";
import { apiStatus } from "../src/status.js";
import { HEALTHY, json } from "./helpers.js";

const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// The browser only ever talks to its own origin. A path the client calls
// without a rewrite 404s in production while every local test stays green.
test("every path the app requests has a production rewrite and a dev proxy", async () => {
  const requested = new Set();
  globalThis.fetch = async (url) => { requested.add(url); return json(HEALTHY); };

  await apiStatus.check();
  await scanImage({ mode: "auto", mediaType: "image/jpeg", base64: "QUJD" });
  await sendChat({ tab: "ask", webSearch: false, messages: [{ role: "user", text: "hi" }] });

  assert.deepEqual([...requested].sort(), ["/chat", "/health", "/scan"]);
  const rewritten = vercel.rewrites.map((r) => r.source);
  const proxied = Object.keys(viteConfig.server.proxy);
  for (const path of requested) {
    assert.ok(rewritten.includes(path), `${path} has no rewrite in vercel.json, so it would 404 in production`);
    assert.ok(proxied.includes(path), `${path} has no proxy in vite.config.js, so it would fail in dev`);
  }
});

test("every production rewrite keeps its path and points at the one API host", () => {
  const hosts = new Set();
  for (const { source, destination } of vercel.rewrites) {
    const url = new URL(destination);
    assert.equal(url.pathname, source);
    hosts.add(url.origin);
  }
  assert.equal(hosts.size, 1, `rewrites point at more than one host: ${[...hosts].join(", ")}`);
});
