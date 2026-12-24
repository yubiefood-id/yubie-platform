import assert from "node:assert/strict";
import test from "node:test";
import { SheetsQuotaBudget, isRetryableSheetsFailure, runWithSheetsRetry, sheetsBackoffDelayMs, writeFailureDecision } from "../dist/google-sheets/index.js";

test("backoff follows the documented truncated exponential schedule with at most one second of jitter", () => {
  const none = Array.from({ length: 8 }, (_, index) => sheetsBackoffDelayMs(index + 1, () => 0));
  assert.deepEqual(none, [1000, 2000, 4000, 8000, 16000, 32000, 32000, 32000]);
  const jittered = sheetsBackoffDelayMs(1, () => 0.999);
  assert.equal(jittered >= 1000 && jittered <= 2000, true);
  assert.equal(sheetsBackoffDelayMs(7, () => 1), 32000);
});

test("quota errors retry, transient write outcomes reconcile first, permission and request errors stop", () => {
  assert.equal(writeFailureDecision("rate_limited"), "retry");
  assert.equal(writeFailureDecision("unavailable"), "reconcile_before_retry");
  for (const code of ["not_configured", "permission_denied", "not_found", "invalid_argument", "http_error"]) assert.equal(writeFailureDecision(code), "stop");
  assert.equal(isRetryableSheetsFailure("rate_limited"), true);
  assert.equal(isRetryableSheetsFailure("unavailable"), true);
  assert.equal(isRetryableSheetsFailure("permission_denied"), false);
});

test("reads retry with backoff until the attempt budget is spent", async () => {
  const sleeps = [];
  const calls = [];
  const outcome = await runWithSheetsRetry({
    attempts: 4,
    random: () => 0,
    sleep: async (ms) => { sleeps.push(ms); },
    operation: async (attempt) => { calls.push(attempt); return attempt < 4 ? { retry: "rate_limited" } : "TEST_ONLY_ROWS"; },
  });
  assert.deepEqual(outcome, { ok: true, value: "TEST_ONLY_ROWS", attempts: 4 });
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
  const exhausted = await runWithSheetsRetry({ attempts: 3, random: () => 0, sleep: async () => {}, operation: async () => ({ retry: "rate_limited" }) });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.attempts, 3);
  assert.equal(exhausted.failure.outcomeKnown, true);
});

test("a non-retryable failure stops immediately and an ambiguous write outcome is never replayed", async () => {
  const denied = await runWithSheetsRetry({ attempts: 5, sleep: async () => { assert.fail("must not sleep"); }, operation: async () => ({ retry: "permission_denied" }) });
  assert.equal(denied.ok, false);
  assert.equal(denied.attempts, 1);
  assert.equal(denied.failure.outcomeKnown, true);
  const writes = [];
  const ambiguous = await runWithSheetsRetry({ attempts: 5, sleep: async () => { assert.fail("must not sleep"); }, operation: async () => { writes.push(1); return { retry: "unavailable", ambiguous: true }; } });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.attempts, 1);
  assert.equal(ambiguous.failure.outcomeKnown, false);
  assert.equal(writes.length, 1);
});

test("a quota budget without its request kind fails closed instead of being ignored", async () => {
  const budget = new SheetsQuotaBudget({ readsPerMinute: 60, writesPerMinute: 60 });
  const sent = [];
  await assert.rejects(runWithSheetsRetry({ attempts: 1, budget, operation: async () => { sent.push(1); return "TEST_ONLY_ROWS"; } }), RangeError);
  await assert.rejects(runWithSheetsRetry({ attempts: 1, budgetKind: "read", operation: async () => { sent.push(1); return "TEST_ONLY_ROWS"; } }), RangeError);
  assert.equal(sent.length, 0);
});

test("the retry loop waits for a quota slot before sending again", async () => {
  let now = 0;
  const sleeps = [];
  const outcome = await runWithSheetsRetry({
    attempts: 2,
    budget: new SheetsQuotaBudget({ readsPerMinute: 1, writesPerMinute: 1 }, () => now),
    budgetKind: "read",
    sleep: async (ms) => { sleeps.push(ms); now += ms; },
    random: () => 0,
    operation: async (attempt) => (attempt === 1 ? { retry: "rate_limited" } : "TEST_ONLY_ROWS"),
  });
  assert.deepEqual(outcome, { ok: true, value: "TEST_ONLY_ROWS", attempts: 2 });
  assert.deepEqual(sleeps, [1000, 59_000]);
});

test("the quota budget keeps reads and writes separately below sixty per minute", () => {
  let now = 1_000_000;
  const budget = new SheetsQuotaBudget({ readsPerMinute: 60, writesPerMinute: 60 }, () => now);
  for (let index = 0; index < 60; index++) assert.equal(budget.tryAcquire("read"), true);
  assert.equal(budget.tryAcquire("read"), false);
  assert.equal(budget.tryAcquire("write"), true);
  const wait = budget.waitMs("read");
  assert.equal(wait > 0 && wait <= 60_000, true);
  now += 60_001;
  assert.equal(budget.tryAcquire("read"), true);
  assert.throws(() => new SheetsQuotaBudget({ readsPerMinute: 0, writesPerMinute: 60 }), RangeError);
});
