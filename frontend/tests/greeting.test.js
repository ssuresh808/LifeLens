import assert from "node:assert/strict";
import { test } from "node:test";
import { greeting } from "../src/greeting.js";

test("the greeting follows the visitor's clock", () => {
  assert.equal(greeting("ask", 3).kicker, "Up late");
  assert.equal(greeting("ask", 9).kicker, "Good morning");
  assert.equal(greeting("ask", 14).kicker, "Good afternoon");
  assert.equal(greeting("ask", 20).kicker, "Good evening");
});

test("the cook tab asks about the meal that is next", () => {
  assert.equal(greeting("cook", 2).title, "Midnight snack?");
  assert.equal(greeting("cook", 8).title, "What's for breakfast?");
  assert.equal(greeting("cook", 13).title, "What's for lunch?");
  assert.equal(greeting("cook", 19).title, "What are we cooking tonight?");
});

test("every tab has a line, and none uses a dash the house style forbids", () => {
  for (const tab of ["cook", "scan", "ask"]) {
    for (let hour = 0; hour < 24; hour += 1) {
      const { kicker, title } = greeting(tab, hour);
      assert.ok(kicker && title);
      assert.doesNotMatch(kicker + title, /[–—]/);
    }
  }
});
