import assert from "node:assert/strict";
import test from "node:test";
import { GoogleSheetsClient, SHEETS_API_ORIGIN, SheetsShadowComparator, SHEETS_PROJECTION_SCHEMAS, SheetsTransport, buildExpectedRow } from "../dist/google-sheets/index.js";

// End-to-end shadow comparison on a synthetic fixture. The transport, Core rows and clock are fakes.
const WORKBOOK = "TEST_ONLY_SYNTHETIC_WORKBOOK_ID_0123456789";
const TOKEN = "TEST_ONLY_ACCESS_TOKEN";
const pipeline = SHEETS_PROJECTION_SCHEMAS.find((schema) => schema.view === "sales.pipeline");
const HEADER = [...pipeline.columns];
const sheetRow = (recordId, version, stage = "new") => [recordId, version, "2026-12-24T11:00:00Z", "2026-12-24T11:05:00Z", "current", recordId, stage, "TEST_ONLY_OWNER", "TEST_ONLY_ACTION"];
const expected = (recordId, version, stage = "new") => buildExpectedRow(pipeline, {
  recordId,
  version,
  sourceUpdatedAtUtc: "2026-12-24T11:00:00Z",
  syncStatus: "current",
  business: { lead_id: recordId, stage, owner: "TEST_ONLY_OWNER", next_action: "TEST_ONLY_ACTION" },
});
const table = (...rows) => new Response(JSON.stringify({ range: "Pipeline!A1:Z1000", majorDimension: "ROWS", values: [HEADER, ...rows] }), { status: 200 });

function harness(responses, rows = []) {
  const calls = [];
  const sleeps = [];
  const fetchFn = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? table();
  };
  const client = new GoogleSheetsClient({ spreadsheetId: WORKBOOK, tabs: ["Pipeline"], transport: new SheetsTransport({ accessToken: () => TOKEN, fetchFn, timeoutMs: 5_000 }) });
  const comparator = new SheetsShadowComparator({ client, expected: async () => rows, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0, attempts: 3, clock: () => "2026-12-24T11:06:00Z" });
  return { calls, sleeps, client, comparator };
}
const outcomes = (result) => result.comparisons.map((row) => [row.recordId, row.outcome, row.kind]);

test("the registry holds only the two read projections Core can already produce, versioned", () => {
  assert.deepEqual(SHEETS_PROJECTION_SCHEMAS.map((schema) => [schema.view, schema.tab, schema.schemaVersion, [...schema.integerColumns]]), [
    ["sales.pipeline", "Pipeline", 1, []],
    ["sales.orders", "Orders", 1, ["total"]],
  ]);
  assert.deepEqual(SHEETS_PROJECTION_SCHEMAS[1].columns.slice(5), ["order_id", "channel", "order_status", "payment_status", "total"]);
});

test("a shadow run compares Core rows with the sheet read-back in one bounded read", async () => {
  const f = harness([table(sheetRow("LEAD-1", 1), sheetRow("LEAD-2", 1, "won"), sheetRow("LEAD-3", 9), sheetRow("LEAD-X", 1))], [expected("LEAD-1", 1), expected("LEAD-2", 1), expected("LEAD-3", 1), expected("LEAD-4", 1)]);
  const result = await f.comparator.compare("sales.pipeline");
  assert.equal(result.ok, true);
  assert.equal(result.readAtUtc, "2026-12-24T11:06:00Z");
  assert.equal(result.sourceUpdatedAtUtc, "2026-12-24T11:00:00Z");
  assert.deepEqual(outcomes(result), [["LEAD-1", "in_sync", null], ["LEAD-2", "divergence", "content_mismatch"], ["LEAD-3", "divergence", "sheet_newer"], ["LEAD-4", "would_update", "missing"], ["LEAD-X", "divergence", "unknown_record"]]);
  assert.deepEqual(f.calls, [`GET ${SHEETS_API_ORIGIN}/v4/spreadsheets/${WORKBOOK}/values/Pipeline!A1%3AZ1000?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`]);
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
});

test("only registered views on allowlisted tabs reach the provider", async () => {
  const unregistered = harness([], [expected("LEAD-1", 1)]);
  assert.equal((await unregistered.comparator.compare("finance.payments")).code, "refused");
  const otherTab = harness([], [expected("LEAD-1", 1)]);
  assert.equal((await otherTab.comparator.compare("sales.orders")).code, "refused");
  const noSource = harness([]);
  const pending = new SheetsShadowComparator({ client: noSource.client, expected: async () => null, sleep: async () => {}, attempts: 1 });
  assert.equal((await pending.compare("sales.pipeline")).code, "not_configured");
  const broken = harness([]);
  const failing = new SheetsShadowComparator({ client: broken.client, expected: async () => { throw new Error("TEST_ONLY_DATABASE_DOWN"); }, sleep: async () => {}, attempts: 1 });
  assert.equal((await failing.compare("sales.pipeline")).code, "unavailable");
  assert.equal(unregistered.calls.length + otherTab.calls.length + noSource.calls.length + broken.calls.length, 0);
});

test("a quota rejection is retried with backoff; header drift and bad cells stop for an operator", async () => {
  const quota = harness([new Response("{}", { status: 429 }), table(sheetRow("LEAD-1", 1))], [expected("LEAD-1", 1)]);
  assert.deepEqual(outcomes(await quota.comparator.compare("sales.pipeline")), [["LEAD-1", "in_sync", null]]);
  assert.deepEqual(quota.sleeps, [1000]);
  assert.equal(quota.calls.length, 2);
  const drift = harness([new Response(JSON.stringify({ range: "Pipeline!A1:Z1000", majorDimension: "ROWS", values: [[...HEADER, "region"]] }), { status: 200 })]);
  assert.equal((await drift.comparator.compare("sales.pipeline")).code, "schema_mismatch");
  const bad = harness([table(sheetRow("has space", 1))]);
  assert.equal((await bad.comparator.compare("sales.pipeline")).code, "invalid_response");
  const denied = harness([new Response("{}", { status: 403 })]);
  assert.equal((await denied.comparator.compare("sales.pipeline")).code, "permission_denied");
  assert.equal(drift.calls.length + bad.calls.length + denied.calls.length, 3);
  assert.deepEqual([...drift.sleeps, ...bad.sleeps, ...denied.sleeps], []);
});

test("an interrupted read yields no partial result, and a rerun reconciles to the same comparison", async () => {
  const rows = [expected("LEAD-1", 1), expected("LEAD-2", 3)];
  const down = harness([new Error("TEST_ONLY_TIMEOUT"), new Error("TEST_ONLY_TIMEOUT"), new Error("TEST_ONLY_TIMEOUT")], rows);
  assert.deepEqual(await down.comparator.compare("sales.pipeline"), { ok: false, code: "unavailable" });
  assert.equal(down.calls.length, 3);
  assert.deepEqual(down.sleeps, [1000, 2000]);
  const recovered = await harness([table(sheetRow("LEAD-1", 1), sheetRow("LEAD-2", 4, "won"))], rows).comparator.compare("sales.pipeline");
  const clean = await harness([table(sheetRow("LEAD-1", 1), sheetRow("LEAD-2", 4, "won"))], rows).comparator.compare("sales.pipeline");
  assert.deepEqual(recovered, clean);
  assert.deepEqual(outcomes(recovered), [["LEAD-1", "in_sync", null], ["LEAD-2", "divergence", "sheet_newer"]]);
});
