import assert from "node:assert/strict";
import test from "node:test";
import * as handler from "../dist/sheets-projection-handler.js";

// Fake outbox only. The sync callback stands in for the shadow projection use case.
function store(events) {
  const done = { completed: [], retried: [] };
  return { done, store: { claim: async () => events, complete: async (event) => { done.completed.push(event.id); }, retry: async (event) => { done.retried.push(event.id); } } };
}

test("the Sheets projection outbox completes reported and dead-lettered runs and leaves retries pending", async () => {
  const f = store([
    { id: "RUN-OK", eventType: "sheets.projection.sync_requested", aggregateId: "sales.pipeline", attempt: 1 },
    { id: "RUN-RETRY", eventType: "sheets.projection.sync_requested", aggregateId: "sales.pipeline", attempt: 2 },
    { id: "RUN-DEAD", eventType: "sheets.projection.sync_requested", aggregateId: "sales.orders", attempt: 6 },
    { id: "OPS-FOREIGN", eventType: "ops.changed", aggregateId: "TEST_ONLY_ORDER", attempt: 1 },
  ]);
  const seen = [];
  const result = await handler.processSheetsProjectionOutbox(f.store, async (event) => {
    seen.push([event.id, event.view, event.attempt]);
    if (event.id === "RUN-RETRY") return { status: "retry" };
    return { status: event.id === "RUN-DEAD" ? "dead_letter" : "reported" };
  });
  assert.deepEqual(result, { completed: 2, failed: 2 });
  assert.deepEqual(f.done.completed, ["RUN-OK", "RUN-DEAD"]);
  assert.deepEqual([...f.done.retried].sort(), ["OPS-FOREIGN", "RUN-RETRY"]);
  assert.deepEqual(seen, [["RUN-OK", "sales.pipeline", 1], ["RUN-RETRY", "sales.pipeline", 2], ["RUN-DEAD", "sales.orders", 6]]);
  assert.deepEqual([...handler.SHEETS_PROJECTION_EVENT_TYPES], ["sheets.projection.sync_requested"]);
});

test("a sync that throws is retried and never acknowledged", async () => {
  const f = store([{ id: "RUN-THROW", eventType: "sheets.projection.sync_requested", aggregateId: "sales.pipeline", attempt: 1 }]);
  const result = await handler.processSheetsProjectionOutbox(f.store, async () => { throw new Error("TEST_ONLY_PROVIDER_DOWN"); });
  assert.deepEqual(result, { completed: 0, failed: 1 });
  assert.deepEqual(f.done.completed, []);
  assert.deepEqual(f.done.retried, ["RUN-THROW"]);
});
