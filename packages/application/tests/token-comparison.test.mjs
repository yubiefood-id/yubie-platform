import assert from "node:assert/strict";
import test from "node:test";
import { tokensMatch } from "../dist/index.js";

test("token comparison retains exact equality for ordinary tokens", () => {
  assert.equal(tokensMatch("synthetic-token", "synthetic-token"), true);
  assert.equal(tokensMatch("synthetic-token", "synthetic-tokem"), false);
  assert.equal(tokensMatch("synthetic-token", "short"), false);
});

test("token comparison rejects unequal Unicode encodings without throwing", () => {
  assert.equal(tokensMatch("a", "é"), false);
  assert.equal(tokensMatch("é", "a"), false);
  assert.equal(tokensMatch("é", "é"), true);
});

test("token comparison preserves exact UTF-16 code units", () => {
  assert.equal(tokensMatch("\uD800", "\uFFFD"), false);
  assert.equal(tokensMatch("\uD800", "\uD801"), false);
  assert.equal(tokensMatch("\uD800", "\uD800"), true);
});
