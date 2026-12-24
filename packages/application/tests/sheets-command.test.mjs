import assert from "node:assert/strict";
import test from "node:test";
import { SHEETS_COMMAND_PERMISSIONS, SHEETS_COMMAND_TYPES, canSubmitSheetsCommand, normalizeSheetsCommand, sheetsCommandHash, sheetsCommandReplayDecision } from "../dist/use-cases/sheets-command.js";

// Synthetic example in the shape of the proposed command contract (Operations OS 06). Nothing here is a real identifier.
const command = () => ({ schemaVersion: 1, commandId: "CMD-TEST-01", type: "sheets.projection.resync", targetId: "sales.pipeline", expectedVersion: 4, payload: { reason: "TEST_ONLY resync after header review" } });

test("one narrow command type is admitted and it changes no business state", () => {
  assert.deepEqual([...SHEETS_COMMAND_TYPES], ["sheets.projection.resync"]);
  assert.equal(SHEETS_COMMAND_PERMISSIONS["sheets.projection.resync"], "sheets:sync");
  const normalized = normalizeSheetsCommand(command());
  assert.deepEqual(normalized, command());
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.payload), true);
});

test("malformed or unknown command fields are rejected", () => {
  const rejected = [
    null,
    [],
    { ...command(), actor: "TEST_ONLY_FORGED_SUBJECT" },
    { ...command(), role: "admin" },
    { ...command(), schemaVersion: 2 },
    { ...command(), type: "inventory.count.apply" },
    { ...command(), type: "refund.full" },
    { ...command(), commandId: "has space" },
    { ...command(), targetId: "Sales Pipeline" },
    { ...command(), expectedVersion: -1 },
    { ...command(), expectedVersion: 1.5 },
    { ...command(), expectedVersion: "4" },
    { ...command(), payload: "resync" },
    { ...command(), payload: { ...command().payload, force: true } },
    { ...command(), payload: { reason: "" } },
    { ...command(), payload: { reason: "bad\u0007reason" } },
  ];
  const { payload, ...withoutPayload } = command();
  rejected.push(withoutPayload);
  for (const input of rejected) assert.throws(() => normalizeSheetsCommand(input), /Invalid sheets command/, JSON.stringify(input));
  assert.deepEqual(normalizeSheetsCommand({ ...command(), payload: {} }).payload, {});
});

test("the command hash identifies the intent: stable under payload key order, blind to the command id, changed by any other field", () => {
  const first = normalizeSheetsCommand(command());
  assert.equal(sheetsCommandHash(first), sheetsCommandHash(normalizeSheetsCommand(command())));
  assert.equal(sheetsCommandHash(first).length, 64);
  // The command id is the lookup key, so the same intent submitted under a new id hashes the same.
  assert.equal(sheetsCommandHash(normalizeSheetsCommand({ ...command(), commandId: "CMD-TEST-02" })), sheetsCommandHash(first));
  for (const changed of [{ ...command(), targetId: "sales.orders" }, { ...command(), expectedVersion: 5 }, { ...command(), payload: { reason: "TEST_ONLY different intent" } }]) {
    assert.notEqual(sheetsCommandHash(first), sheetsCommandHash(normalizeSheetsCommand(changed)));
  }
});

test("replay returns the receipt, a changed payload conflicts, and a new command is accepted", () => {
  const incoming = normalizeSheetsCommand(command());
  const hash = sheetsCommandHash(incoming);
  assert.equal(sheetsCommandReplayDecision(null, incoming), "accept");
  assert.equal(sheetsCommandReplayDecision({ requestHash: hash }, incoming), "return_receipt");
  assert.equal(sheetsCommandReplayDecision({ requestHash: "0".repeat(64) }, incoming), "conflict");
});

test("the command stays closed until the sheets permission is allocated in the domain role map", () => {
  assert.equal(canSubmitSheetsCommand(["operator"], "sheets.projection.resync"), false);
  assert.equal(canSubmitSheetsCommand(["admin"], "sheets.projection.resync"), false);
  assert.equal(canSubmitSheetsCommand([], "sheets.projection.resync"), false);
  const allocated = (roles, permission) => permission === "sheets:sync" && roles.includes("operator");
  assert.equal(canSubmitSheetsCommand(["operator"], "sheets.projection.resync", allocated), true);
  assert.equal(canSubmitSheetsCommand(["viewer"], "sheets.projection.resync", allocated), false);
});
