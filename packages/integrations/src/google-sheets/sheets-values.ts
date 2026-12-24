import { createHash } from "node:crypto";
import { SHEETS_TAB_PATTERN, isSheetsCell, type SheetsCell } from "./sheets-client.js";

/**
 * Projection row rules for the Sheets control plane (Operations OS 05).
 * Every managed row carries this metadata; identity is the stable record_id,
 * never the row number.
 */
export const PROJECTION_METADATA_COLUMNS = ["record_id", "version", "source_updated_at_utc", "projected_at_utc", "sync_status"] as const;
/** Rewritten by every projection, so they are excluded from the content hash. */
const VOLATILE_COLUMNS: readonly string[] = ["projected_at_utc", "sync_status"];
export const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const COLUMN_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** Column names that must never be projected: no contact details, free text or secrets. */
export const RESTRICTED_COLUMN_PATTERN = /phone|email|address|whatsapp|message|note|password|token|secret|otp|conversation|chat/i;
export const MAX_CELL_LENGTH = 1_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const VIEW_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;

export interface ProjectionSchema {
  readonly view: string;
  readonly tab: string;
  readonly schemaVersion: number;
  readonly columns: readonly string[];
  /** Columns that must hold a whole number (IDR amounts, quantities) or unknown; never a decimal or numeric text. */
  readonly integerColumns: readonly string[];
}

export function defineProjectionSchema(input: {
  view: string;
  tab: string;
  schemaVersion: number;
  businessColumns: readonly string[];
  integerColumns?: readonly string[];
}): ProjectionSchema {
  if (!VIEW_PATTERN.test(input.view)) throw new RangeError(`Invalid projection view: ${input.view}`);
  if (!SHEETS_TAB_PATTERN.test(input.tab)) throw new RangeError(`Invalid projection tab: ${input.tab}`);
  if (!Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1) throw new RangeError("Projection schema version must be a positive integer");
  const metadata: readonly string[] = PROJECTION_METADATA_COLUMNS;
  for (const column of input.businessColumns) {
    if (!COLUMN_NAME_PATTERN.test(column) || metadata.includes(column)) throw new RangeError(`Invalid business column: ${column}`);
    if (RESTRICTED_COLUMN_PATTERN.test(column)) throw new RangeError(`Restricted column may not be projected: ${column}`);
  }
  if (new Set(input.businessColumns).size !== input.businessColumns.length) throw new RangeError("Duplicate business column");
  const integerColumns = input.integerColumns ?? [];
  if (new Set(integerColumns).size !== integerColumns.length || !integerColumns.every((column) => input.businessColumns.includes(column))) {
    throw new RangeError("Integer columns must be unique business columns");
  }
  return {
    view: input.view,
    tab: input.tab,
    schemaVersion: input.schemaVersion,
    columns: [...PROJECTION_METADATA_COLUMNS, ...input.businessColumns],
    integerColumns: [...integerColumns],
  };
}

function isWholeNumberOrNull(cell: SheetsCell): boolean {
  return cell === null || (typeof cell === "number" && Number.isSafeInteger(cell));
}

type CellCheck = { ok: true; cell: SheetsCell } | { ok: false; code: "invalid_cell" | "formula_cell" };

/** Untrusted sheet content: a leading `=` is a formula and is reported, never evaluated or trusted. */
function normalizeSheetCell(value: unknown): CellCheck {
  if (typeof value === "string" && value.startsWith("=")) return { ok: false, code: "formula_cell" };
  return normalizeTrustedCell(value);
}

/** Trusted Core data destined for a RAW write: text stays inert, so formula-looking text is allowed through unchanged. */
function normalizeTrustedCell(value: unknown): CellCheck {
  if (value === undefined || value === null || value === "") return { ok: true, cell: null };
  if (typeof value === "string") {
    if (CONTROL_CHARACTERS.test(value) || value.length > MAX_CELL_LENGTH) return { ok: false, code: "invalid_cell" };
    return { ok: true, cell: value };
  }
  return isSheetsCell(value) ? { ok: true, cell: value } : { ok: false, code: "invalid_cell" };
}

/** Stable content hash over every non-volatile column, so a rewrite that only refreshes timestamps compares as in sync. */
export function rowHash(schema: ProjectionSchema, cells: readonly SheetsCell[]): string {
  const stable = schema.columns.map((column, index) => (VOLATILE_COLUMNS.includes(column) ? null : cells[index] ?? null));
  return createHash("sha256").update(JSON.stringify([schema.view, schema.schemaVersion, stable])).digest("hex");
}

export interface ProjectionRow {
  /** 1-based sheet row, header included; for diagnostics only, never identity. */
  readonly rowNumber: number;
  readonly recordId: string;
  readonly version: number;
  /** Cells in schema column order. */
  readonly cells: readonly SheetsCell[];
  readonly hash: string;
}

export interface ParsedProjection {
  readonly header: readonly string[];
  readonly rows: readonly ProjectionRow[];
}

export type ProjectionParseCode = "schema_mismatch" | "invalid_cell" | "duplicate_record_id" | "formula_cell";

export type ProjectionParseResult =
  | { ok: true; value: ParsedProjection }
  | { ok: false; code: ProjectionParseCode; rowNumber: number | null; column: string | null };

/**
 * Parses a read-back table. The header may be reordered but must match the
 * schema exactly: a changed header is drift, and the writer must pause rather
 * than guess. Blank cells are unknown (null), never zero.
 */
export function parseProjectionTable(schema: ProjectionSchema, values: readonly (readonly unknown[])[]): ProjectionParseResult {
  const failed = (code: ProjectionParseCode, rowNumber: number | null = null, column: string | null = null): ProjectionParseResult => ({ ok: false, code, rowNumber, column });
  const [header, ...data] = values;
  if (!header || !header.every((cell) => typeof cell === "string")) return failed("schema_mismatch");
  const names = header as readonly string[];
  if (names.length !== schema.columns.length || new Set(names).size !== names.length || !schema.columns.every((column) => names.includes(column))) {
    return failed("schema_mismatch");
  }
  const rows: ProjectionRow[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < data.length; index++) {
    const source = data[index] ?? [];
    const rowNumber = index + 2;
    if (source.length > names.length) return failed("invalid_cell", rowNumber);
    const cells: SheetsCell[] = [];
    for (const column of schema.columns) {
      const normalized = normalizeSheetCell(source[names.indexOf(column)]);
      if (!normalized.ok) return failed(normalized.code, rowNumber, column);
      if (schema.integerColumns.includes(column) && !isWholeNumberOrNull(normalized.cell)) return failed("invalid_cell", rowNumber, column);
      cells.push(normalized.cell);
    }
    const recordId = cells[0];
    const version = cells[1];
    if (typeof recordId !== "string" || !RECORD_ID_PATTERN.test(recordId)) return failed("invalid_cell", rowNumber, "record_id");
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return failed("invalid_cell", rowNumber, "version");
    if (seen.has(recordId)) return failed("duplicate_record_id", rowNumber, "record_id");
    seen.add(recordId);
    rows.push({ rowNumber, recordId, version, cells, hash: rowHash(schema, cells) });
  }
  return { ok: true, value: { header: names, rows } };
}

export interface ExpectedRow {
  readonly recordId: string;
  readonly version: number;
  /** Cells in schema column order; `projected_at_utc` is filled in by the writer. */
  readonly cells: readonly SheetsCell[];
}

/** Builds the row Core expects the sheet to hold. Invalid input is a programming error and throws. */
export function buildExpectedRow(schema: ProjectionSchema, input: {
  recordId: string;
  version: number;
  sourceUpdatedAtUtc: string;
  syncStatus: string;
  projectedAtUtc?: string;
  business: Readonly<Record<string, SheetsCell>>;
}): ExpectedRow {
  if (!RECORD_ID_PATTERN.test(input.recordId)) throw new RangeError(`Invalid record id: ${input.recordId}`);
  if (!Number.isSafeInteger(input.version) || input.version < 1) throw new RangeError(`Invalid version for ${input.recordId}`);
  const cells = schema.columns.map((column): unknown => {
    if (column === "record_id") return input.recordId;
    if (column === "version") return input.version;
    if (column === "source_updated_at_utc") return input.sourceUpdatedAtUtc;
    if (column === "projected_at_utc") return input.projectedAtUtc ?? null;
    if (column === "sync_status") return input.syncStatus;
    if (!Object.hasOwn(input.business, column)) throw new RangeError(`Missing business column: ${column}`);
    return input.business[column] ?? null;
  });
  const normalized = cells.map((cell) => normalizeTrustedCell(cell));
  const rejected = normalized.find((result) => !result.ok);
  if (rejected && !rejected.ok) throw new RangeError(`Invalid cell for ${input.recordId}: ${rejected.code}`);
  const resolved = normalized.map((result) => (result.ok ? result.cell : null));
  schema.columns.forEach((column, index) => {
    if (schema.integerColumns.includes(column) && !isWholeNumberOrNull(resolved[index] ?? null)) throw new RangeError(`Invalid cell for ${input.recordId}: ${column} must be a whole number`);
  });
  return { recordId: input.recordId, version: input.version, cells: resolved };
}

/** Validates an expected row and returns its cells unchanged, ready for a RAW `values:batchUpdate`. */
export function encodeRowForRawWrite(schema: ProjectionSchema, row: ExpectedRow): SheetsCell[] {
  if (!RECORD_ID_PATTERN.test(row.recordId) || !Number.isSafeInteger(row.version) || row.version < 1 || row.cells.length !== schema.columns.length) {
    throw new RangeError(`Invalid expected row: ${row.recordId}`);
  }
  return row.cells.map((cell, index) => {
    const normalized = normalizeTrustedCell(cell);
    if (!normalized.ok) throw new RangeError(`Invalid cell for ${row.recordId}: ${normalized.code}`);
    const column = schema.columns[index] ?? "";
    if (schema.integerColumns.includes(column) && !isWholeNumberOrNull(normalized.cell)) throw new RangeError(`Invalid cell for ${row.recordId}: ${column} must be a whole number`);
    return normalized.cell;
  });
}

export type ComparisonKind = "missing" | "stale" | "sheet_newer" | "unknown_record" | "content_mismatch";

export interface RowComparison {
  readonly recordId: string;
  readonly outcome: "in_sync" | "would_update" | "divergence";
  readonly kind: ComparisonKind | null;
  readonly sheetRow: number | null;
}

/**
 * Shadow comparison of Core's expected rows with the sheet read-back.
 * Divergence is reported, never overwritten: a newer sheet version, an unknown
 * record, or same-version content that differs from Core.
 */
export function compareProjection(schema: ProjectionSchema, expected: readonly ExpectedRow[], actual: ParsedProjection): RowComparison[] {
  const expectedIds = expected.map((row) => row.recordId);
  if (new Set(expectedIds).size !== expectedIds.length) throw new RangeError("Duplicate expected record id");
  for (const row of expected) {
    if (!RECORD_ID_PATTERN.test(row.recordId) || !Number.isSafeInteger(row.version) || row.version < 1 || row.cells.length !== schema.columns.length) {
      throw new RangeError(`Invalid expected row: ${row.recordId}`);
    }
  }
  const byId = new Map(actual.rows.map((row) => [row.recordId, row] as const));
  const comparisons: RowComparison[] = [];
  for (const row of expected) {
    const sheet = byId.get(row.recordId);
    if (!sheet) comparisons.push({ recordId: row.recordId, outcome: "would_update", kind: "missing", sheetRow: null });
    else if (sheet.version < row.version) comparisons.push({ recordId: row.recordId, outcome: "would_update", kind: "stale", sheetRow: sheet.rowNumber });
    else if (sheet.version > row.version) comparisons.push({ recordId: row.recordId, outcome: "divergence", kind: "sheet_newer", sheetRow: sheet.rowNumber });
    else if (sheet.hash !== rowHash(schema, row.cells)) comparisons.push({ recordId: row.recordId, outcome: "divergence", kind: "content_mismatch", sheetRow: sheet.rowNumber });
    else comparisons.push({ recordId: row.recordId, outcome: "in_sync", kind: null, sheetRow: sheet.rowNumber });
  }
  const known = new Set(expectedIds);
  for (const row of actual.rows) {
    if (!known.has(row.recordId)) comparisons.push({ recordId: row.recordId, outcome: "divergence", kind: "unknown_record", sheetRow: row.rowNumber });
  }
  return comparisons;
}

export interface ProjectionSummary {
  readonly inSync: number;
  readonly wouldUpdate: number;
  readonly divergence: number;
}

export function projectionSummary(comparisons: readonly RowComparison[]): ProjectionSummary {
  return {
    inSync: comparisons.filter((row) => row.outcome === "in_sync").length,
    wouldUpdate: comparisons.filter((row) => row.outcome === "would_update").length,
    divergence: comparisons.filter((row) => row.outcome === "divergence").length,
  };
}
