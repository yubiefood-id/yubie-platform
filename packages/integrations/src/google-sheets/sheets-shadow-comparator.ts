import { GoogleSheetsClient, type SheetsCell, type SheetsFailureCode } from "./sheets-client.js";
import { SHEETS_PROJECTION_SCHEMAS } from "./sheets-projection-registry.js";
import { runWithSheetsRetry, type SheetsQuotaBudget } from "./sheets-retry.js";
import { compareProjection, parseProjectionTable, type ExpectedRow, type ProjectionSchema, type RowComparison } from "./sheets-values.js";

export type ShadowFailure = SheetsFailureCode | "schema_mismatch" | "outbox_unavailable";

/** Structurally identical to the application use case's comparator result; no layer imports the other. */
export type ShadowCompareResult =
  | { ok: true; comparisons: readonly RowComparison[]; readAtUtc: string; sourceUpdatedAtUtc: string | null }
  | { ok: false; code: ShadowFailure };

export interface SheetsShadowComparatorOptions {
  readonly client: GoogleSheetsClient;
  readonly schemas?: readonly ProjectionSchema[];
  /** Core's expected rows for a view, in schema column order. Returns null while Core cannot state them yet. */
  readonly expected: (schema: ProjectionSchema) => Promise<readonly ExpectedRow[] | null>;
  /** One bounded A1 range per read; the registry tab must fit inside it. */
  readonly range?: string;
  readonly attempts?: number;
  readonly budget?: SheetsQuotaBudget;
  readonly clock?: () => string;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

type ReadAttempt = { rows: SheetsCell[][] } | { rejected: "refused" | "invalid_response" };

/**
 * Joins Core's expected rows to the workbook read-back.
 *
 * One bounded read per attempt, retried only for quota and transient failures.
 * Parsing and comparison happen after the read, so an interrupted run yields no
 * partial result and a rerun reconciles to the same comparison. Never writes.
 */
export class SheetsShadowComparator {
  private readonly options: SheetsShadowComparatorOptions;

  constructor(options: SheetsShadowComparatorOptions) {
    this.options = options;
  }

  async compare(view: string): Promise<ShadowCompareResult> {
    const schema = (this.options.schemas ?? SHEETS_PROJECTION_SCHEMAS).find((candidate) => candidate.view === view);
    if (!schema || !this.options.client.allows(schema.tab)) return { ok: false, code: "refused" };

    let expectedRows: readonly ExpectedRow[] | null;
    try {
      expectedRows = await this.options.expected(schema);
    } catch {
      return { ok: false, code: "unavailable" };
    }
    if (!expectedRows) return { ok: false, code: "not_configured" };

    const range = this.options.range ?? "A1:Z1000";
    const outcome = await runWithSheetsRetry<ReadAttempt>({
      attempts: this.options.attempts ?? 3,
      ...(this.options.sleep ? { sleep: this.options.sleep } : {}),
      ...(this.options.random ? { random: this.options.random } : {}),
      ...(this.options.budget ? { budget: this.options.budget, budgetKind: "read" as const } : {}),
      operation: async () => {
        const read = await this.options.client.readRange(schema.tab, range);
        if (read.ok) return { rows: read.value.values };
        return read.code === "refused" || read.code === "invalid_response" ? { rejected: read.code } : { retry: read.code };
      },
    });
    if (!outcome.ok) return { ok: false, code: outcome.failure.code };
    if ("rejected" in outcome.value) return { ok: false, code: outcome.value.rejected };

    const parsed = parseProjectionTable(schema, outcome.value.rows);
    if (!parsed.ok) return { ok: false, code: parsed.code === "schema_mismatch" ? "schema_mismatch" : "invalid_response" };
    const comparisons = compareProjection(schema, expectedRows, parsed.value);

    const sourceIndex = schema.columns.indexOf("source_updated_at_utc");
    const stamps = expectedRows
      .map((row) => row.cells[sourceIndex])
      .filter((cell): cell is string => typeof cell === "string" && Number.isFinite(Date.parse(cell)));
    return {
      ok: true,
      comparisons,
      readAtUtc: (this.options.clock ?? (() => new Date().toISOString()))(),
      sourceUpdatedAtUtc: stamps.length > 0 ? stamps.reduce((newest, stamp) => (stamp > newest ? stamp : newest)) : null,
    };
  }
}
