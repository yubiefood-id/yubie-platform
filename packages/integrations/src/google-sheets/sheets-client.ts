import { SheetsTransport, type SheetsHttpError, type SheetsHttpFailure } from "./sheets-transport.js";

export const SPREADSHEET_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
/**
 * Tab titles this adapter accepts: no apostrophes and no leading digit, so a
 * title can never break out of the range it is quoted into.
 */
export const SHEETS_TAB_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_ -]{0,99}$/;
/** A1 cell range such as `A1:F500` or `A2:Z`. */
export const A1_RANGE_PATTERN = /^[A-Z]{1,3}[1-9]\d*(?::[A-Z]{1,3}(?:[1-9]\d*)?)?$/;

export type SheetsCell = string | number | boolean | null;
/** UNFORMATTED_VALUE returns calculated, unformatted values; FORMULA returns formulas unevaluated. */
export type SheetsReadRender = "UNFORMATTED_VALUE" | "FORMULA";
export type SheetsFailureCode = "refused" | "invalid_response" | SheetsHttpError;

export interface SheetsFailureMeta {
  status: number | null;
  retryable: boolean;
  outcomeKnown: boolean;
}

export interface SheetsRange {
  tab: string;
  range: string;
  values: SheetsCell[][];
}

export type SheetsReadResult =
  | { ok: true; value: SheetsRange }
  | { ok: false; code: SheetsFailureCode; failure: SheetsFailureMeta };

const REFUSED: SheetsFailureMeta = Object.freeze({ status: null, retryable: false, outcomeKnown: true });

export function isSheetsCell(value: unknown): value is SheetsCell {
  return value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value));
}

/** Reads the sheet title out of a range echoed by the API, quoted (`'My Tab'!A1`) or not. */
export function sheetTitleOf(range: string): string | null {
  if (range.startsWith("'")) {
    let title = "";
    for (let index = 1; index < range.length; index++) {
      const char = range[index] ?? "";
      if (char === "'") {
        if (range[index + 1] === "'") {
          title += "'";
          index++;
          continue;
        }
        return range[index + 1] === "!" ? title : null;
      }
      title += char;
    }
    return null;
  }
  const bang = range.indexOf("!");
  return bang > 0 ? range.slice(0, bang) : null;
}

export interface GoogleSheetsClientOptions {
  spreadsheetId: string;
  tabs: readonly string[];
  transport: SheetsTransport;
}

/**
 * Read-only client for one allowlisted workbook and an allowlist of its tabs.
 *
 * Phase one has no write path: `writeValues()` refuses without a network call.
 * The workbook and tabs are fixed at construction and cannot be supplied per
 * call, so no request input can widen access.
 */
export class GoogleSheetsClient {
  readonly spreadsheetId: string;
  readonly tabs: readonly string[];
  private readonly transport: SheetsTransport;

  constructor(options: GoogleSheetsClientOptions) {
    if (!SPREADSHEET_ID_PATTERN.test(options.spreadsheetId)) throw new RangeError("Invalid spreadsheet id");
    if (
      !options.tabs.length
      || options.tabs.some((tab) => !SHEETS_TAB_PATTERN.test(tab))
      || new Set(options.tabs).size !== options.tabs.length
    ) {
      throw new RangeError("A non-empty allowlist of unique tab titles is required");
    }
    this.spreadsheetId = options.spreadsheetId;
    this.tabs = [...options.tabs];
    this.transport = options.transport;
  }

  allows(tab: string): boolean {
    return this.tabs.includes(tab);
  }

  async readRange(tab: string, range: string, render: SheetsReadRender = "UNFORMATTED_VALUE"): Promise<SheetsReadResult> {
    if (!this.allows(tab) || !A1_RANGE_PATTERN.test(range)) return { ok: false, code: "refused", failure: REFUSED };
    const result = await this.transport.request(
      `/v4/spreadsheets/${this.spreadsheetId}/values/${encodeURIComponent(`${tab}!${range}`)}?majorDimension=ROWS&valueRenderOption=${render}`,
      { method: "GET" },
    );
    if (!result.ok) return { ok: false, code: result.failure.code, failure: result.failure };
    return parseRange(tab, range, result.status, result.text);
  }

  /** A projection write is a later, separately approved step. Until then this makes no network call. */
  writeValues(): Promise<{ ok: false; code: "refused" }> {
    return Promise.resolve({ ok: false, code: "refused" });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRange(tab: string, range: string, status: number, text: string): SheetsReadResult {
  const invalid = (): SheetsReadResult => ({ ok: false, code: "invalid_response", failure: { status, retryable: false, outcomeKnown: true } });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid();
  }
  if (!isRecord(body) || typeof body.range !== "string" || sheetTitleOf(body.range) !== tab) return invalid();
  if (body.majorDimension !== undefined && body.majorDimension !== "ROWS") return invalid();
  const values = body.values === undefined ? [] : body.values;
  if (!Array.isArray(values) || !values.every((row) => Array.isArray(row) && row.every(isSheetsCell))) return invalid();
  return { ok: true, value: { tab, range, values: values as SheetsCell[][] } };
}

export type { SheetsHttpFailure };
