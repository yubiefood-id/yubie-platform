/**
 * HTTP transport for the Google Sheets API v4 (SHEET-01).
 *
 * The origin is pinned and cannot be overridden. The access token is read for
 * every request, sent as a bearer token, and never returned or stored here.
 * Sheets scopes apply to a whole spreadsheet, so this transport narrows nothing
 * by itself: the client that uses it owns the workbook and tab allowlist.
 */
export const SHEETS_API_ORIGIN = "https://sheets.googleapis.com";

export type SheetsHttpError =
  | "not_configured"
  | "rate_limited"
  | "unavailable"
  | "permission_denied"
  | "not_found"
  | "invalid_argument"
  | "http_error";

export interface SheetsHttpFailure {
  code: SheetsHttpError;
  /** HTTP status of the provider response; null when no response arrived. */
  status: number | null;
  retryable: boolean;
  /** false when the provider may have applied the request (network failure, timeout, 5xx). */
  outcomeKnown: boolean;
}

export type SheetsHttpResult =
  | { ok: true; status: number; text: string }
  | { ok: false; failure: SheetsHttpFailure };

export interface SheetsHttpResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface SheetsRequestInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  redirect: "error";
  signal: AbortSignal;
}

export type SheetsFetch = (url: string, init: SheetsRequestInit) => Promise<SheetsHttpResponse>;

export interface SheetsTransportOptions {
  /** Called for every request; an empty value fails closed before any network call. */
  accessToken: () => string | Promise<string>;
  fetchFn?: SheetsFetch;
  timeoutMs?: number;
}

/**
 * Google documents a 180 second server-side processing limit; the client gives
 * up far earlier so a stalled request cannot outlive its outbox lease.
 */
export const SHEETS_REQUEST_TIMEOUT_MS = 20_000;

export function sheetsFailure(code: SheetsHttpError, status: number | null = null): SheetsHttpFailure {
  switch (code) {
    case "rate_limited":
      return { code, status, retryable: true, outcomeKnown: true };
    case "unavailable":
      return { code, status, retryable: true, outcomeKnown: false };
    default:
      return { code, status, retryable: false, outcomeKnown: true };
  }
}

/** Maps a provider HTTP status to a bounded failure class. 429 is the only documented quota signal. */
export function classifySheetsStatus(status: number): SheetsHttpFailure {
  if (status === 429) return sheetsFailure("rate_limited", status);
  if (status === 408 || status >= 500) return sheetsFailure("unavailable", status);
  if (status === 401 || status === 403) return sheetsFailure("permission_denied", status);
  if (status === 404) return sheetsFailure("not_found", status);
  if (status === 400 || status === 422) return sheetsFailure("invalid_argument", status);
  return sheetsFailure("http_error", status);
}

export class SheetsTransport {
  private readonly accessToken: () => string | Promise<string>;
  private readonly fetchFn: SheetsFetch;
  private readonly timeoutMs: number;

  constructor(options: SheetsTransportOptions) {
    this.accessToken = options.accessToken;
    this.fetchFn = options.fetchFn ?? (fetch as unknown as SheetsFetch);
    this.timeoutMs = options.timeoutMs ?? SHEETS_REQUEST_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1) throw new RangeError("Invalid Sheets request timeout");
  }

  /** `pathAndQuery` is built by the client and must stay on the values endpoint of the pinned origin. */
  async request(pathAndQuery: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<SheetsHttpResult> {
    if (!/^\/v4\/spreadsheets\/[A-Za-z0-9_-]+\/values\//.test(pathAndQuery)) {
      return { ok: false, failure: sheetsFailure("invalid_argument") };
    }
    const token = await this.accessToken();
    if (!token) return { ok: false, failure: sheetsFailure("not_configured") };
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
    let body: string | undefined;
    if (init.body !== undefined) {
      body = JSON.stringify(init.body);
      headers["Content-Type"] = "application/json";
    }
    const requestInit: SheetsRequestInit = {
      method: init.method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
      ...(body === undefined ? {} : { body }),
    };
    let response: SheetsHttpResponse;
    try {
      response = await this.fetchFn(`${SHEETS_API_ORIGIN}${pathAndQuery}`, requestInit);
    } catch {
      return { ok: false, failure: sheetsFailure("unavailable") };
    }
    if (!response.ok) return { ok: false, failure: classifySheetsStatus(response.status) };
    try {
      return { ok: true, status: response.status, text: await response.text() };
    } catch {
      return { ok: false, failure: sheetsFailure("unavailable", response.status) };
    }
  }
}
