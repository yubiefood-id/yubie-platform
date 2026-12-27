import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import test from "node:test";
import { tokensMatch } from "../dist/index.js";

/*
 * COM-02 (ports PR #114). tokensMatch guards the Xendit x-callback-token, the
 * web-proxy token and the customer CSRF / delivery-PIN signatures. It used to
 * compare a UTF-16 code-unit count and then UTF-8 bytes. Two strings of equal
 * length such as "a" and "é" have unequal UTF-8 byte lengths, so
 * timingSafeEqual threw; and two different strings that UTF-8 encodes alike (a
 * lone surrogate and U+FFFD) compared equal. The comparison now runs over
 * UTF-16LE bytes, an exact image of the JavaScript string.
 */

/** The comparison this change replaces (main f802dd9). Exact for ASCII input only. */
function utf8Reference(a, b) {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Deterministic generator so every corpus below is reproducible. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function generate(random, count, maxLength, alphabet) {
  return Array.from({ length: count }, () => {
    const length = Math.floor(random() * (maxLength + 1));
    return Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
  });
}

const PRINTABLE_ASCII = Array.from({ length: 0x5f }, (_, code) => String.fromCharCode(0x20 + code));
const ALL_ASCII = Array.from({ length: 0x80 }, (_, code) => String.fromCharCode(code));

const ALPHABET = [
  ..."abcXYZ019 _-éÿ€中",
  "\u0080", "\u0100", "\ufffd",
  "\ud800", "\udbff", "\udc00", "\udfff", // lone surrogates
];

const CORPUS = [
  "", "a", "b", "A", "0", " ", "~", "\u0000", "\u007f",
  // Equal code-unit length, unequal UTF-8 byte length: threw before this change.
  "é", "\u00ff", "\u0080", "€", "中", "\ud83d\ude00", "ab",
  // Distinct strings that UTF-8 encodes alike: compared equal before this change.
  "\ud800", "\udbff", "\udc00", "\udfff", "\ufffd",
  // Same length and easily confused, still different strings.
  "Ａ", "ο", "webhook-secret", "webhook-sécret",
  "0123456789abcdef".repeat(4),
  "s".repeat(64),
  PRINTABLE_ASCII.join(""),
];

// The three tests below are PR #114's, carried over unchanged
// (review/checkout-recovery-token-comparison-20261206, commits e89ba03 and fdf2ca9).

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

test("token comparison never throws and is true exactly for equal JavaScript strings", () => {
  const random = seeded(0x5ec02);
  const inputs = [...CORPUS, ...generate(random, 160, 6, ALPHABET)];
  let compared = 0;
  for (const a of inputs) {
    for (const b of inputs) {
      assert.equal(tokensMatch(a, b), a === b, JSON.stringify([a, b]));
      compared += 1;
    }
  }
  assert.ok(compared > 20_000);
});

test("inputs where the UTF-8 comparison threw or accepted two different strings", () => {
  // Same number of code units, more UTF-8 bytes: the replaced comparison throws.
  for (const [a, b] of [["a", "é"], ["é", "a"], ["ab", "\ud83d\ude00"], ["\u007f", "\u00ff"]]) {
    assert.throws(() => utf8Reference(a, b), { code: "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH" });
    assert.equal(tokensMatch(a, b), false);
  }
  // UTF-8 writes a lone surrogate as U+FFFD, so the replaced comparison answers true.
  for (const [a, b] of [["\ud800", "\ufffd"], ["\ud800", "\ud801"], ["\udc00", "\udfff"]]) {
    assert.equal(utf8Reference(a, b), true);
    assert.equal(tokensMatch(a, b), false);
  }
});

test("ASCII tokens keep the outcome of the UTF-8 comparison this change replaces", () => {
  // Every ASCII code point against every ASCII code point, in both orders.
  for (const a of ALL_ASCII) {
    for (const b of ALL_ASCII) {
      assert.equal(utf8Reference(a, b), a === b, "the reference is exact on ASCII");
      assert.equal(tokensMatch(a, b), utf8Reference(a, b), JSON.stringify([a, b]));
    }
  }

  const random = seeded(0xa5c11);
  const tokens = [PRINTABLE_ASCII.join(""), ...generate(random, 120, 48, PRINTABLE_ASCII)];
  for (const token of tokens) {
    assert.equal(tokensMatch(token, token), utf8Reference(token, token));
    for (let position = 0; position < token.length; position += 1) {
      const head = token.slice(0, position);
      const tail = token.slice(position + 1);
      const replaced = head + (token[position] === "!" ? "?" : "!") + tail;
      assert.notEqual(replaced, token);
      assert.equal(tokensMatch(token, replaced), utf8Reference(token, replaced), JSON.stringify([token, replaced]));
      assert.equal(tokensMatch(replaced, token), utf8Reference(replaced, token), JSON.stringify([replaced, token]));
      // A deletion or an insertion changes the length.
      assert.equal(tokensMatch(token, head + tail), false);
      assert.equal(tokensMatch(head + "!" + token.slice(position), token), false);
    }
    assert.equal(tokensMatch(token, token + "!"), false);
    assert.equal(tokensMatch("!" + token, token), false);
  }
  for (const [index, a] of tokens.entries()) {
    for (const b of tokens.slice(index + 1)) {
      assert.equal(tokensMatch(a, b), utf8Reference(a, b));
      assert.equal(tokensMatch(b, a), utf8Reference(b, a));
    }
  }
});
