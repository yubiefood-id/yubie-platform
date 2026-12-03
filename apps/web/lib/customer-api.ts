export class CustomerRequestError extends Error {
  constructor(public readonly code: string, public readonly trace: string | null) {
    super(code);
  }
}

/** Expose only the server's opaque request identifier for support. */
function responseTrace(response: Response): string | null {
  const trace = response.headers.get("x-request-id");
  return trace && /^[A-Za-z0-9_-]{1,64}$/.test(trace) ? trace : null;
}

/** Refreshes browser binding before writes; no customer data enters URLs/storage. */
export async function customerRequest<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", data?: unknown): Promise<T> {
  const bootstrap = await fetch("/api/auth/session", { cache: "no-store" });
  const session = await bootstrap.json();
  if (!bootstrap.ok || typeof session.data?.csrfToken !== "string") throw new Error("SESSION_UNAVAILABLE");
  const response = await fetch(path, { method, headers: { "content-type": "application/json", "x-csrf-token": session.data.csrfToken }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) {
    const code = response.status === 401 ? "SESSION_EXPIRED" : "CUSTOMER_REQUEST_FAILED";
    // Keep the shared account callers' existing error messages.
    const detail = result?.code === "LOCATION_OUTSIDE_SERVICE_AREA" || result?.code === "RATE_LIMITED" ? result.code : code;
    throw new CustomerRequestError(detail, responseTrace(response));
  }
  return result.data as T;
}
