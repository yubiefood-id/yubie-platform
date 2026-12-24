import type { OperationsOutbox } from "@yubie/application";

/**
 * Durable pump for Sheets shadow projection runs (SHEET-01).
 *
 * The outbox instance must be constructed with exactly these event types, as
 * `PostgresOperationsOutbox` claims one disjoint type set per consumer. Nothing
 * is scheduled or wired here: queue registration in the worker entrypoint is an
 * integration-owner change.
 */
export const SHEETS_PROJECTION_EVENT_TYPES: readonly string[] = ["sheets.projection.sync_requested"];

export type SheetsProjectionRunOutcome = { status: "reported" | "dead_letter" } | { status: "retry" };

export async function processSheetsProjectionOutbox(
  store: OperationsOutbox,
  sync: (event: { id: string; view: string; attempt: number }) => Promise<SheetsProjectionRunOutcome>,
): Promise<{ completed: number; failed: number }> {
  const events = await store.claim(20);
  let completed = 0;
  let failed = 0;
  for (const event of events) {
    try {
      if (!SHEETS_PROJECTION_EVENT_TYPES.includes(event.eventType)) throw new Error("Unsupported Sheets projection event");
      const outcome = await sync({ id: event.id, view: event.aggregateId, attempt: event.attempt });
      // A retryable read failure stays pending for the outbox's own schedule.
      // A reported run and a dead letter are both finished work for the outbox.
      if (outcome.status === "retry") throw new Error("SHEETS_PROJECTION_RETRY_PENDING");
      await store.complete(event);
      completed++;
    } catch {
      await store.retry(event);
      failed++;
    }
  }
  return { completed, failed };
}
