import type { OutboxRepository } from "../ports.js";

/**
 * Shadow projection for the Sheets control plane (Operations OS 04 step 3, 05 and gate A13).
 *
 * Core reads the workbook, compares it with what PostgreSQL says the rows
 * should be, and reports. It never writes: there is no write port here, and the
 * run refuses to start if the write gate below is ever opened without review.
 * PostgreSQL stays the only authority; a lagging or unavailable sheet delays a
 * report, never checkout.
 */

/** The literal `false` is the gate. A projection write has to edit this function and its tests first. */
export function sheetsProjectionWriteDecision(): { allowed: false; reason: "shadow_only_not_approved" } {
  return { allowed: false, reason: "shadow_only_not_approved" };
}

export type SheetsProjectionFailure =
  | "refused"
  | "not_configured"
  | "rate_limited"
  | "unavailable"
  | "permission_denied"
  | "not_found"
  | "invalid_argument"
  | "http_error"
  | "schema_mismatch"
  | "invalid_response"
  | "outbox_unavailable";

/** Quota, transport and storage failures clear on their own. Permission and schema failures need an operator. */
const RETRYABLE_FAILURES: readonly string[] = ["rate_limited", "unavailable", "outbox_unavailable"];

const VIEW_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export interface ProjectionRowComparison {
  readonly recordId: string;
  readonly outcome: "in_sync" | "would_update" | "divergence";
  readonly kind: string | null;
}

/** Provider-neutral boundary: the adapter behind it reads, parses and compares. No Google type crosses it. */
export interface SheetsShadowComparator {
  compare(view: string): Promise<
    | { ok: true; comparisons: readonly ProjectionRowComparison[]; readAtUtc: string; sourceUpdatedAtUtc: string | null }
    | { ok: false; code: SheetsProjectionFailure }
  >;
}

export interface ProjectionSummary {
  readonly inSync: number;
  readonly wouldUpdate: number;
  readonly divergence: number;
}

export type SheetsShadowOutcome =
  | { status: "reported"; summary: ProjectionSummary; lagMs: number | null }
  | { status: "retry"; attempt: number; delayMs: number; code: SheetsProjectionFailure }
  | { status: "dead_letter"; attempt: number; code: SheetsProjectionFailure };

export const SHEETS_PROJECTION_MAX_ATTEMPTS = 6;

/** Exponential backoff: 1 min, 2, 4, 8, 16, capped at 30 min, the same schedule as the ERPNext shadow reconcile. */
export function sheetsProjectionRetryDelayMs(attempt: number): number {
  return Math.min(60_000 * 2 ** Math.max(attempt - 1, 0), 30 * 60_000);
}

export async function runSheetsShadowProjection(input: {
  view: string;
  runId: string;
  attempt: number;
  now: string;
  projection: SheetsShadowComparator;
  outbox: OutboxRepository;
}): Promise<SheetsShadowOutcome> {
  if (sheetsProjectionWriteDecision().allowed) throw new Error("Sheets projection must be reviewed before any write is enabled");
  if (!VIEW_PATTERN.test(input.view)) throw new RangeError("Invalid projection view");
  if (!RUN_ID_PATTERN.test(input.runId)) throw new RangeError("Invalid projection run id");
  if (!Number.isSafeInteger(input.attempt) || input.attempt < 1) throw new RangeError("Projection attempt must be a positive integer");

  const compared = await input.projection.compare(input.view);
  if (!compared.ok) return recordFailure(input, compared.code);

  const divergences = compared.comparisons.filter((row) => row.outcome === "divergence");
  const summary: ProjectionSummary = {
    inSync: compared.comparisons.filter((row) => row.outcome === "in_sync").length,
    wouldUpdate: compared.comparisons.filter((row) => row.outcome === "would_update").length,
    divergence: divergences.length,
  };
  if (divergences.length > 0) {
    // Record ids and comparison kinds only. Cell values never leave the comparator.
    const enqueued = await input.outbox.enqueue({
      eventType: "sheets.projection.divergence_reported",
      aggregateType: "sheets_projection_run",
      aggregateId: input.runId,
      dedupeKey: `sheets_projection:${input.runId}:report`,
      payloadJson: JSON.stringify({
        runId: input.runId,
        view: input.view,
        ...summary,
        divergences: divergences.map((row) => ({ recordId: row.recordId, kind: row.kind })),
      }),
      availableAt: input.now,
    });
    if (!enqueued.ok) return recordFailure(input, "outbox_unavailable");
  }

  const lagMs = compared.sourceUpdatedAtUtc === null ? Number.NaN : Date.parse(compared.readAtUtc) - Date.parse(compared.sourceUpdatedAtUtc);
  return { status: "reported", summary, lagMs: Number.isFinite(lagMs) ? lagMs : null };
}

async function recordFailure(
  input: { view: string; runId: string; attempt: number; now: string; outbox: OutboxRepository },
  code: SheetsProjectionFailure,
): Promise<SheetsShadowOutcome> {
  if (RETRYABLE_FAILURES.includes(code) && input.attempt < SHEETS_PROJECTION_MAX_ATTEMPTS) {
    return { status: "retry", attempt: input.attempt + 1, delayMs: sheetsProjectionRetryDelayMs(input.attempt), code };
  }
  const enqueued = await input.outbox.enqueue({
    eventType: "sheets.projection.dead_letter",
    aggregateType: "sheets_projection_run",
    aggregateId: input.runId,
    dedupeKey: `sheets_projection:${input.runId}:dead_letter`,
    payloadJson: JSON.stringify({ runId: input.runId, view: input.view, attempt: input.attempt, code }),
    availableAt: input.now,
  });
  if (!enqueued.ok) throw new Error(`Sheets projection dead letter could not be recorded: ${code}`);
  return { status: "dead_letter", attempt: input.attempt, code };
}
