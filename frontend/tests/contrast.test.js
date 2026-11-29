/** The palette is black, white and one blue. Every pair of colours that carries
 * text or marks a control is held to WCAG 2.2 AA here, in both themes, so a
 * later tweak to a token cannot quietly make something unreadable. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

function tokens(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `no ${selector} block`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2]]));
}

const light = tokens(":root");
const dark = { ...light, ...tokens('[data-theme="dark"]') };

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background]: body-size text needs 4.5 to 1 (WCAG 1.4.3).
const TEXT = [
  ["ink", "bg"], ["ink", "surface"], ["ink", "sunken"], ["ink", "blue-soft"],
  ["ink-2", "bg"], ["ink-2", "surface"], ["ink-2", "sunken"],
  ["ink-3", "bg"], ["ink-3", "surface"], ["ink-3", "sunken"],
  ["blue-ink", "bg"], ["blue-ink", "surface"], ["blue-ink", "sunken"], ["blue-ink", "blue-soft"],
  ["on-blue", "blue"],
  ["warn", "warn-soft"], ["warn", "bg"],
];
// What marks a control or its state needs 3 to 1 against what is next to it (WCAG 1.4.11).
const CONTROLS = [
  ["edge", "bg"], ["edge", "surface"], ["edge", "sunken"],
  ["blue", "bg"], ["blue", "surface"],
  ["blue-ink", "bg"],
];

for (const [name, theme] of [["light", light], ["dark", dark]]) {
  test(`${name}: the page is true ${name === "light" ? "white" : "black"}`, () => {
    assert.equal(theme.bg.toUpperCase(), name === "light" ? "#FFFFFF" : "#000000");
  });
  for (const [fg, bg] of TEXT) {
    test(`${name}: ${fg} on ${bg} is readable`, () => {
      const got = ratio(theme[fg], theme[bg]);
      assert.ok(got >= 4.5, `${theme[fg]} on ${theme[bg]} is ${got.toFixed(2)} to 1; text needs 4.5`);
    });
  }
  for (const [mark, beside] of CONTROLS) {
    test(`${name}: ${mark} stands out from ${beside}`, () => {
      const got = ratio(theme[mark], theme[beside]);
      assert.ok(got >= 3, `${theme[mark]} beside ${theme[beside]} is ${got.toFixed(2)} to 1; a control needs 3`);
    });
  }
}

test("blue is the only accent: no other hue is defined as a token", () => {
  const hues = Object.keys(light).filter((k) => !/^(bg|surface|sunken|line|edge|ink|blue|on-blue|warn)/.test(k));
  assert.deepEqual(hues, []);
});

test("the stylesheet uses the tokens, with no stray colours outside them", () => {
  const body = css.slice(css.indexOf("\n* {"));
  assert.deepEqual(body.match(/#[0-9A-Fa-f]{3,8}\b/g) || [], []);
});
