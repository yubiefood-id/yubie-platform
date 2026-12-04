import assert from "node:assert/strict";
import test from "node:test";
import { saveCustomerAddress } from "../dist/index.js";

const now = "2026-12-04T12:00:00.000Z";
const nextExpiry = "2027-01-03T12:00:00.000Z";
const actor = { userId: "synthetic-user", sessionHash: "synthetic-session", authenticatedAt: now };
const details = {
  label: "Rumah", recipientName: "Synthetic Customer", recipientPhone: "+6281234567890",
  fullAddress: "Jl. Synthetic No. 9", province: "Jawa Barat", city: "Kabupaten Bogor",
  district: "Cibinong", subdistrict: "", postalCode: "16911", building: "", rt: "", rw: "",
  notes: "", countryCode: "ID",
};
const confirmed = { latitude: -6.4817, longitude: 106.8543, source: "map", confirmed: true, validationToken: "synthetic-fresh-proof" };

function fixture(expiresAt) {
  const { validationToken, ...point } = confirmed;
  const previous = {
    id: "adr_synthetic", userId: actor.userId, address: details, isDefault: true,
    pin: { ...point, confirmedAt: "2026-11-04T12:00:00.000Z", expiresAt },
    createdAt: "2026-11-04T12:00:00.000Z", updatedAt: "2026-11-04T12:00:00.000Z",
  };
  const writes = [];
  const repos = {
    authSessions: { findByTokenHash: async hash => ({ ok: true, value: hash === actor.sessionHash ? {
      userId: actor.userId, expiresAt: "2026-12-05T12:00:00.000Z", revokedAt: null, createdAt: now,
    } : null }) },
    customerAddresses: {
      lockOwner: async () => {},
      find: async (owner, id) => owner === actor.userId && id === previous.id ? previous : null,
      list: async () => [previous],
      save: async address => { writes.push(address); },
    },
    audit: { append: async () => ({ ok: true, value: undefined }) },
  };
  const deps = {
    tx: { run: async (_label, fn) => fn(repos) }, clock: { now: () => now },
    ids: { nextId: () => "synthetic-new" },
    verifyPin: async pin => pin.validationToken === confirmed.validationToken,
  };
  return { previous, writes, deps };
}

for (const expiry of ["2026-12-04T11:59:59.999Z", now]) {
  test(`fresh proof refreshes the same saved point at expired expiry ${expiry}`, async () => {
    const { previous, writes, deps } = fixture(expiry);
    const result = await saveCustomerAddress({ actor, id: previous.id, address: { pin: confirmed } }, deps);
    assert.equal(result.ok, true);
    assert.equal(result.value.pin?.latitude, confirmed.latitude);
    assert.equal(result.value.pin?.longitude, confirmed.longitude);
    assert.equal(result.value.pin?.confirmedAt, now);
    assert.equal(result.value.pin?.expiresAt, nextExpiry);
    assert.equal(result.value.pin?.validationToken, undefined);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0], result.value);
  });
}

test("fresh proof for an unchanged still-live point does not extend its retention", async () => {
  const { previous, deps } = fixture("2026-12-04T12:00:00.001Z");
  const result = await saveCustomerAddress({ actor, id: previous.id, address: { pin: confirmed } }, deps);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.pin, previous.pin);
});

test("saving details without new proof does not resurrect an expired point", async () => {
  const { previous, deps, writes } = fixture(now);
  const result = await saveCustomerAddress({ actor, id: previous.id, address: { notes: "Synthetic note" } }, deps);
  assert.equal(result.ok, true);
  assert.equal(result.value.pin, null);
  assert.equal(writes[0].pin, null);
});

test("explicit removal clears a still-live point", async () => {
  const { previous, deps } = fixture("2026-12-05T12:00:00.000Z");
  const result = await saveCustomerAddress({ actor, id: previous.id, address: { pin: null } }, deps);
  assert.equal(result.ok, true);
  assert.equal(result.value.pin, null);
});

test("rejected proof does not save or refresh a point", async () => {
  const { previous, deps, writes } = fixture(now);
  const result = await saveCustomerAddress({ actor, id: previous.id, address: { pin: { ...confirmed, validationToken: "rejected" } } }, deps);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "validation");
  assert.equal(writes.length, 0);
});

test("a newly verified different point receives fresh retention", async () => {
  const { previous, deps } = fixture("2026-12-05T12:00:00.000Z");
  const result = await saveCustomerAddress({ actor, id: previous.id, address: { pin: { ...confirmed, latitude: -6.49 } } }, deps);
  assert.equal(result.ok, true);
  assert.equal(result.value.pin?.latitude, -6.49);
  assert.equal(result.value.pin?.expiresAt, nextExpiry);
});
