import assert from "node:assert/strict";
import test from "node:test";
import { A1_RANGE_PATTERN, GoogleSheetsClient, SHEETS_API_ORIGIN, SheetsTransport, sheetTitleOf } from "../dist/google-sheets/index.js";

// Synthetic identifiers only. No real workbook id, account or token appears here.
const WORKBOOK = "TEST_ONLY_SYNTHETIC_WORKBOOK_ID_0123456789";
const TOKEN = "TEST_ONLY_ACCESS_TOKEN";
const HEADER = ["record_id", "version", "lead_id", "stage", "owner", "next_action"];

function okResponse(values = [HEADER], range = "Pipeline!A1:F2") {
  return new Response(JSON.stringify({ range, majorDimension: "ROWS", values }), { status: 200 });
}

function harness(responses = []) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, method: init.method, redirect: init.redirect, authorization: init.headers.Authorization, body: init.body });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? okResponse();
  };
  const client = new GoogleSheetsClient({
    spreadsheetId: WORKBOOK,
    tabs: ["Pipeline", "Orders"],
    transport: new SheetsTransport({ accessToken: () => TOKEN, fetchFn, timeoutMs: 5_000 }),
  });
  return { calls, client };
}

test("reads one allowlisted tab from the pinned origin with an explicit render option", async () => {
  const { calls, client } = harness();
  const read = await client.readRange("Pipeline", "A1:F2");
  assert.equal(read.ok, true);
  assert.equal(read.value.tab, "Pipeline");
  assert.deepEqual(read.value.values[0], HEADER);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].redirect, "error");
  assert.equal(calls[0].url, `${SHEETS_API_ORIGIN}/v4/spreadsheets/${WORKBOOK}/values/Pipeline!A1%3AF2?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`);
  assert.equal(calls[0].authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].body, undefined);

  await client.readRange("Orders", "A2:Z", "FORMULA");
  assert.match(calls[1].url, /Orders!A2%3AZ\?majorDimension=ROWS&valueRenderOption=FORMULA$/);
});

test("anything outside the workbook and tab allowlist is refused without a network call", async () => {
  const { calls, client } = harness();
  assert.equal((await client.readRange("Customers", "A1:B2")).code, "refused");
  assert.equal((await client.readRange("Pipeline'!A1", "A1:B2")).code, "refused");
  assert.equal((await client.readRange("Pipeline", "A1:B2'!C1")).code, "refused");
  assert.equal((await client.readRange("Pipeline", "https://evil.example/")).code, "refused");
  assert.equal(calls.length, 0);
  const unused = new SheetsTransport({ accessToken: () => TOKEN, fetchFn: async () => { throw new Error("must not be called"); } });
  assert.throws(() => new GoogleSheetsClient({ spreadsheetId: "https://evil.example/x", tabs: ["Pipeline"], transport: unused }), RangeError);
  assert.throws(() => new GoogleSheetsClient({ spreadsheetId: WORKBOOK, tabs: [], transport: unused }), RangeError);
  assert.throws(() => new GoogleSheetsClient({ spreadsheetId: WORKBOOK, tabs: ["Pipeline", "Pipeline"], transport: unused }), RangeError);
  assert.equal(A1_RANGE_PATTERN.test("A1:Z500"), true);
  assert.equal(A1_RANGE_PATTERN.test("A0:B2"), false);
  assert.equal(A1_RANGE_PATTERN.test("A1:B2!C3"), false);
});

test("phase one has no write path: writes are refused, make no call and expose no token", async () => {
  const { calls, client } = harness();
  const write = await client.writeValues();
  assert.deepEqual(write, { ok: false, code: "refused" });
  assert.equal(calls.length, 0);
  const read = await client.readRange("Pipeline", "A1:F2");
  assert.equal(JSON.stringify([read, write, client.tabs, client.spreadsheetId]).includes(TOKEN), false);
});

test("responses that are not a clean row range for the requested tab are invalid, never trusted", async () => {
  const bad = [
    okResponse([HEADER], "Customers!A1:F2"),
    new Response(JSON.stringify({ range: "Pipeline!A1:F2", majorDimension: "COLUMNS", values: [HEADER] }), { status: 200 }),
    new Response(JSON.stringify({ range: "Pipeline!A1:F2", values: { not: "rows" } }), { status: 200 }),
    new Response(JSON.stringify({ range: "Pipeline!A1:F2", values: [[{ formula: "=1+1" }, 1]] }), { status: 200 }),
    new Response("not json", { status: 200 }),
  ];
  for (const response of bad) {
    const { client } = harness([response]);
    const read = await client.readRange("Pipeline", "A1:F2");
    assert.equal(read.ok, false);
    assert.equal(read.code, "invalid_response");
  }
  const { client } = harness([new Response(JSON.stringify({ range: "'Pipeline'!A1:F1" }), { status: 200 })]);
  const empty = await client.readRange("Pipeline", "A1:F1");
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.value.values, []);
});

test("provider errors are classified: quota and transient failures retry, permission and request errors stop", async () => {
  const cases = [[429, "rate_limited", true, true], [503, "unavailable", true, false], [403, "permission_denied", false, true], [404, "not_found", false, true], [400, "invalid_argument", false, true], [409, "http_error", false, true]];
  for (const [status, code, retryable, outcomeKnown] of cases) {
    const { client } = harness([new Response(JSON.stringify({ error: { code } }), { status })]);
    const read = await client.readRange("Pipeline", "A1:F2");
    assert.equal(read.ok, false);
    assert.equal(read.code, code);
    assert.equal(read.failure.retryable, retryable);
    assert.equal(read.failure.outcomeKnown, outcomeKnown);
  }
  const offline = harness([new Error("TEST_ONLY_NETWORK_DOWN")]);
  const read = await offline.client.readRange("Pipeline", "A1:F2");
  assert.equal(read.code, "unavailable");
  assert.equal(read.failure.status, null);
  assert.equal(read.failure.retryable, true);
});

test("a missing access token fails closed before any request", async () => {
  const calls = [];
  const client = new GoogleSheetsClient({
    spreadsheetId: WORKBOOK,
    tabs: ["Pipeline"],
    transport: new SheetsTransport({ accessToken: () => "", fetchFn: async (url) => { calls.push(url); return okResponse(); } }),
  });
  const read = await client.readRange("Pipeline", "A1:F2");
  assert.equal(read.ok, false);
  assert.equal(read.code, "not_configured");
  assert.equal(calls.length, 0);
});

test("sheet titles are parsed from the echoed range, quoted or not", () => {
  assert.equal(sheetTitleOf("Pipeline!A1:B2"), "Pipeline");
  assert.equal(sheetTitleOf("'My Tab'!A1:B2"), "My Tab");
  assert.equal(sheetTitleOf("'It''s'!A1"), "It's");
  assert.equal(sheetTitleOf("A1:B2"), null);
});
