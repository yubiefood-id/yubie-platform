import assert from "node:assert/strict";
import test from "node:test";
import { SHEETS_PROJECTION_MAX_ATTEMPTS, runSheetsShadowProjection, sheetsProjectionRetryDelayMs, sheetsProjectionWriteDecision } from "../dist/use-cases/sheets-projection.js";

// Synthetic identifiers only. The comparator and outbox are fakes; nothing here touches a workbook or a database.
const base = { view: "sales.pipeline", runId: "RUN-TEST-1", attempt: 1, now: "2026-12-24T12:00:00Z" };

function outbox(failEnqueue = false) {
  const events = [];
  const seen = new Set();
  return {
    events,
    repo: {
      enqueue: async (event) => {
        if (failEnqueue) return { ok: false };
        if (seen.has(event.dedupeKey)) return { ok: true, value: "duplicate" };
        seen.add(event.dedupeKey);
        events.push(event);
        return { ok: true, value: undefined };
      },
    },
  };
}

function projection(result) {
  const calls = [];
  return { calls, port: { compare: async (view) => { calls.push(view); return typeof result === "function" ? result() : result; } } };
}

const inSync = { ok: true, readAtUtc: "2026-12-24T12:00:45Z", sourceUpdatedAtUtc: "2026-12-24T12:00:00Z", comparisons: [{ recordId: "LEAD-TEST-1", outcome: "in_sync", kind: null }, { recordId: "LEAD-TEST-2", outcome: "in_sync", kind: null }] };
const divergent = { ...inSync, comparisons: [{ recordId: "LEAD-TEST-1", outcome: "in_sync", kind: null }, { recordId: "LEAD-TEST-2", outcome: "divergence", kind: "content_mismatch", cells: ["TEST_ONLY_CELL_VALUE_NEVER_REPORTED"] }, { recordId: "LEAD-UNKNOWN", outcome: "divergence", kind: "unknown_record" }] };

test("the projection write gate is a literal false", () => {
  assert.deepEqual(sheetsProjectionWriteDecision(), { allowed: false, reason: "shadow_only_not_approved" });
});

test("an in-sync shadow run reports freshness and enqueues nothing", async () => {
  const box = outbox();
  const sheet = projection(inSync);
  const outcome = await runSheetsShadowProjection({ ...base, projection: sheet.port, outbox: box.repo });
  assert.deepEqual(outcome, { status: "reported", summary: { inSync: 2, wouldUpdate: 0, divergence: 0 }, lagMs: 45_000 });
  assert.deepEqual(sheet.calls, ["sales.pipeline"]);
  assert.equal(box.events.length, 0);
});

test("divergence is reported once per run with record ids and kinds only, never cell content", async () => {
  const box = outbox();
  const outcome = await runSheetsShadowProjection({ ...base, projection: projection(divergent).port, outbox: box.repo });
  assert.deepEqual(outcome, { status: "reported", summary: { inSync: 1, wouldUpdate: 0, divergence: 2 }, lagMs: 45_000 });
  await runSheetsShadowProjection({ ...base, projection: projection(divergent).port, outbox: box.repo });
  assert.equal(box.events.length, 1);
  const [event] = box.events;
  assert.equal(event.eventType, "sheets.projection.divergence_reported");
  assert.equal(event.dedupeKey, "sheets_projection:RUN-TEST-1:report");
  assert.equal(event.aggregateId, "RUN-TEST-1");
  assert.equal(JSON.stringify(event).includes("TEST_ONLY_CELL_VALUE_NEVER_REPORTED"), false);
  assert.deepEqual(JSON.parse(event.payloadJson).divergences, [{ recordId: "LEAD-TEST-2", kind: "content_mismatch" }, { recordId: "LEAD-UNKNOWN", kind: "unknown_record" }]);
});

test("transient failures retry on the shadow schedule and then dead-letter", async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((attempt) => sheetsProjectionRetryDelayMs(attempt)), [60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000]);
  const box = outbox();
  const retry = await runSheetsShadowProjection({ ...base, projection: projection({ ok: false, code: "unavailable" }).port, outbox: box.repo });
  assert.deepEqual(retry, { status: "retry", attempt: 2, delayMs: 60_000, code: "unavailable" });
  assert.equal(box.events.length, 0);
  const last = await runSheetsShadowProjection({ ...base, attempt: SHEETS_PROJECTION_MAX_ATTEMPTS, projection: projection({ ok: false, code: "rate_limited" }).port, outbox: box.repo });
  assert.deepEqual(last, { status: "dead_letter", attempt: 6, code: "rate_limited" });
  assert.equal(box.events[0].eventType, "sheets.projection.dead_letter");
  assert.equal(box.events[0].dedupeKey, "sheets_projection:RUN-TEST-1:dead_letter");
});

test("permission and schema failures do not spin: they dead-letter on the first attempt", async () => {
  for (const code of ["permission_denied", "not_found", "schema_mismatch", "invalid_response", "refused", "not_configured"]) {
    const box = outbox();
    const outcome = await runSheetsShadowProjection({ ...base, projection: projection({ ok: false, code }).port, outbox: box.repo });
    assert.deepEqual(outcome, { status: "dead_letter", attempt: 1, code });
    assert.equal(box.events.length, 1);
  }
});

test("a dead letter or divergence that cannot be recorded is never reported as success", async () => {
  await assert.rejects(runSheetsShadowProjection({ ...base, projection: projection({ ok: false, code: "permission_denied" }).port, outbox: outbox(true).repo }), /dead letter could not be recorded/);
  const outcome = await runSheetsShadowProjection({ ...base, projection: projection(divergent).port, outbox: outbox(true).repo });
  assert.equal(outcome.status, "retry");
});

test("invalid run identity is refused before any provider call", async () => {
  const sheet = projection(inSync);
  await assert.rejects(runSheetsShadowProjection({ ...base, view: "Sales Pipeline", projection: sheet.port, outbox: outbox().repo }), RangeError);
  await assert.rejects(runSheetsShadowProjection({ ...base, runId: "has space", projection: sheet.port, outbox: outbox().repo }), RangeError);
  await assert.rejects(runSheetsShadowProjection({ ...base, attempt: 0, projection: sheet.port, outbox: outbox().repo }), RangeError);
  assert.equal(sheet.calls.length, 0);
});
