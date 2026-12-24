import { sheetsFailure, type SheetsHttpError, type SheetsHttpFailure } from "./sheets-transport.js";

/**
 * Retry and quota rules for the Sheets adapter. Google publishes per-minute
 * read and write quotas that refill every minute and recommends a truncated
 * exponential backoff with jitter, bounded by a maximum backoff.
 */
export const SHEETS_MAXIMUM_BACKOFF_MS = 32_000;
export const SHEETS_JITTER_MS = 1_000;

/** Wait before retrying after `attempt` failures: 1s, 2s, 4s ... capped, plus at most one second of jitter. */
export function sheetsBackoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.max(Math.trunc(attempt) - 1, 0);
  const jitter = Math.min(Math.max(random(), 0), 1) * SHEETS_JITTER_MS;
  return Math.round(Math.min(2 ** exponent * 1_000 + jitter, SHEETS_MAXIMUM_BACKOFF_MS));
}

export function isRetryableSheetsFailure(code: SheetsHttpError): boolean {
  return code === "rate_limited" || code === "unavailable";
}

export type WriteFailureDecision = "retry" | "reconcile_before_retry" | "stop";

/**
 * What to do after a failed write. A quota rejection is known not to have been
 * applied, so it may be retried. A transient failure may have been applied, so
 * the sheet must be read back before any replay. Everything else stops.
 */
export function writeFailureDecision(code: SheetsHttpError): WriteFailureDecision {
  if (code === "rate_limited") return "retry";
  if (code === "unavailable") return "reconcile_before_retry";
  return "stop";
}

export type SheetsQuotaKind = "read" | "write";

export interface SheetsQuotaLimits {
  /** Google publishes 60 read and 60 write requests per minute per user; a budget may sit at or below that. */
  readonly readsPerMinute: number;
  readonly writesPerMinute: number;
}

/** Sliding one-minute window, tracked separately for reads and writes. */
export class SheetsQuotaBudget {
  private readonly stamps: Record<SheetsQuotaKind, number[]> = { read: [], write: [] };
  private readonly limits: Readonly<Record<SheetsQuotaKind, number>>;
  private readonly now: () => number;

  constructor(limits: SheetsQuotaLimits, now: () => number = () => Date.now()) {
    const resolved: Readonly<Record<SheetsQuotaKind, number>> = { read: limits.readsPerMinute, write: limits.writesPerMinute };
    for (const kind of ["read", "write"] as const) {
      const limit = resolved[kind];
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 60) throw new RangeError("Quota budget must be between 1 and 60 requests per minute");
    }
    this.limits = resolved;
    this.now = now;
  }

  private active(kind: SheetsQuotaKind, at: number): number[] {
    const windowStart = at - 60_000;
    this.stamps[kind] = this.stamps[kind].filter((stamp) => stamp > windowStart);
    return this.stamps[kind];
  }

  tryAcquire(kind: SheetsQuotaKind): boolean {
    const active = this.active(kind, this.now());
    if (active.length >= this.limits[kind]) return false;
    active.push(this.now());
    return true;
  }

  /** Milliseconds until a slot frees; 0 when a request may be sent now. */
  waitMs(kind: SheetsQuotaKind): number {
    const at = this.now();
    const active = this.active(kind, at);
    if (active.length < this.limits[kind]) return 0;
    return Math.max((active[0] ?? at) + 60_000 - at, 1);
  }
}

export interface SheetsRetrySignal {
  readonly retry: SheetsHttpError;
  /** true when the operation may have been applied, so a replay is unsafe. */
  readonly ambiguous?: boolean;
}

export interface SheetsRetryOptions<T> {
  readonly attempts: number;
  readonly operation: (attempt: number) => Promise<T | SheetsRetrySignal>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly budget?: SheetsQuotaBudget;
  readonly budgetKind?: SheetsQuotaKind;
}

export type SheetsRetryOutcome<T> =
  | { ok: true; value: T; attempts: number }
  | { ok: false; failure: SheetsHttpFailure; attempts: number };

function isRetrySignal<T>(value: T | SheetsRetrySignal): value is SheetsRetrySignal {
  return typeof value === "object" && value !== null && "retry" in value && typeof (value as SheetsRetrySignal).retry === "string";
}

/**
 * Runs an operation with bounded attempts. Retries only quota and transient
 * failures, waits with backoff between attempts, and never replays a result
 * flagged as ambiguous.
 */
export async function runWithSheetsRetry<T>(options: SheetsRetryOptions<T>): Promise<SheetsRetryOutcome<T>> {
  if (!Number.isSafeInteger(options.attempts) || options.attempts < 1) throw new RangeError("Retry attempts must be a positive integer");
  // A budget that cannot be applied must not be ignored: that would silently lift the quota cap.
  if ((options.budget === undefined) !== (options.budgetKind === undefined)) throw new RangeError("A quota budget and its request kind must be configured together");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    if (options.budget && options.budgetKind) {
      while (!options.budget.tryAcquire(options.budgetKind)) await sleep(options.budget.waitMs(options.budgetKind));
    }
    const result = await options.operation(attempt);
    if (!isRetrySignal(result)) return { ok: true, value: result, attempts: attempt };
    const failure = sheetsFailure(result.retry);
    if (!failure.retryable || result.ambiguous === true || attempt === options.attempts) return { ok: false, failure, attempts: attempt };
    await sleep(sheetsBackoffDelayMs(attempt, options.random));
  }
  throw new Error("Sheets retry loop ended without an outcome");
}
