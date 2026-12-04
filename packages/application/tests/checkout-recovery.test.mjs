import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutPrincipalKey,
  createFirstPartyCheckout,
  FixedClock,
  InMemoryAuditRepository,
  InMemoryIdempotencyRepository,
  InMemoryInventoryRepository,
  InMemoryOrderRepository,
  InMemoryOutboxRepository,
  InMemoryPaymentEventRepository,
  InMemoryPaymentRepository,
  InMemoryTransactionManager,
  InMemoryWebhookInboxRepository,
  SequentialIdGenerator,
} from "../dist/index.js";

const NOW = "2026-10-20T00:00:00.000Z";

function makeDeps() {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository();
  const inventory = new InMemoryInventoryRepository();
  inventory.seedLot({ id: "lot_r", productId: "flour", sizeId: "250g", lotCode: "R", quantityOnHand: 10, expiryDate: "2027-06-30", status: "released", releasedAt: NOW, releaseReason: "coa", createdAt: NOW });
  const repos = {
    orders,
    payments,
    paymentEvents: new InMemoryPaymentEventRepository(),
    audit: new InMemoryAuditRepository(),
    outbox: new InMemoryOutboxRepository(),
    idempotency: new InMemoryIdempotencyRepository(),
    inbox: new InMemoryWebhookInboxRepository(),
    inventory,
  };
  const provider = {
    created: [],
    behaviour: "ok",
    async createPaymentSession(input) {
      this.created.push(input);
      if (this.behaviour === "throw") throw new Error("socket hang up after request was written");
      if (this.behaviour === "timeout") return { ok: false, error: { code: "timeout", message: "timed out", retryable: true, requestId: "p" } };
      if (this.behaviour === "rate_limit") return { ok: false, error: { code: "unavailable", message: "rate limited", retryable: true, requestId: "p" } };
      return { ok: true, value: { provider: "ipaymu", providerSessionId: `sess-${input.referenceId}`, redirectUrl: `https://sandbox.example/pay/${input.referenceId}`, rawStatus: "ACTIVE", expiresAt: null } };
    },
    async getPaymentSession() { return { ok: true, value: null }; },
    async cancelPaymentSession() { return { ok: true, value: { accepted: true } }; },
  };
  return { orders, payments, inventory, repos, provider, tx: new InMemoryTransactionManager(repos), clock: new FixedClock(NOW), ids: new SequentialIdGenerator() };
}

const INPUT = {
  lines: [{ productId: "flour", sizeId: "250g", quantity: 2 }],
  customerEmail: "recovery@example.com",
  successReturnUrl: "https://staging.example/checkout/success",
  cancelReturnUrl: "https://staging.example/checkout/cancel",
  inventoryMode: "lots",
  provider: "ipaymu",
  idempotencyPrincipal: checkoutPrincipalKey({ guestToken: "R".repeat(43) }),
};

function activeReserved(deps) {
  return [...deps.inventory.reservations.values()].filter((row) => row.status === "active").reduce((sum, row) => sum + row.quantity, 0);
}

for (const behaviour of ["throw", "timeout", "rate_limit"]) {
  test(`provider ${behaviour} after the request was sent: retryable, stock held, no second session on any retry`, async () => {
    const deps = makeDeps();
    deps.provider.behaviour = behaviour;
    const first = await createFirstPartyCheckout({ ...INPUT, idempotencyKey: "a-1" }, deps);
    assert.equal(first.ok, false);
    assert.equal(first.error.retryable, true);
    assert.ok(["timeout", "unavailable"].includes(first.error.code));
    const payment = [...deps.payments.items.values()][0];
    assert.equal(payment.reconciliationState, "ambiguous_create");
    assert.equal(payment.status, "pending");
    assert.equal(activeReserved(deps), 2, "reservation is not released while the outcome is unknown");

    deps.provider.behaviour = "ok";
    const sameKey = await createFirstPartyCheckout({ ...INPUT, idempotencyKey: "a-1" }, deps);
    const newKey = await createFirstPartyCheckout({ ...INPUT, idempotencyKey: "a-2" }, deps);
    for (const retry of [sameKey, newKey]) {
      assert.equal(retry.ok, false);
      assert.equal(retry.error.code, "pending_reconciliation");
    }
    assert.equal(deps.provider.created.length, 1, "the create is never blind-retried");
    assert.equal(deps.payments.items.size, 1);
  });
}

test("DB failure before TX2: session id kept, stock held, a retry is pending and never opens a second session", async () => {
  const deps = makeDeps();
  const failingTx = {
    run: async (operation, work) => {
      if (operation === "checkout.attach_session") throw new Error("connection reset");
      return deps.tx.run(operation, work);
    },
  };
  const first = await createFirstPartyCheckout({ ...INPUT, idempotencyKey: "b-1" }, { ...deps, tx: failingTx });
  assert.equal(first.ok, false);
  assert.equal(first.error.retryable, true);
  const payment = [...deps.payments.items.values()][0];
  assert.equal(payment.reconciliationState, "attach_failed");
  assert.ok(payment.providerSessionId, "session id is never lost");
  assert.equal(activeReserved(deps), 2);

  const retry = await createFirstPartyCheckout({ ...INPUT, idempotencyKey: "b-2" }, deps);
  assert.equal(retry.ok, false);
  assert.equal(retry.error.code, "pending_reconciliation", "a possibly cancelled session link is not handed out");
  assert.equal(deps.provider.created.length, 1);
});

test("confirmed delivery point controls pending checkout identity and expired proof permits exact replay only", async () => {
  const deps = makeDeps();
  const delivery = { address: "Jl. Fixture No. 1", city: "Kota Bandung", postalCode: "40115", phone: "080000000000", pin: { latitude: -6.8, longitude: 107.6 } };
  const input = { ...INPUT, delivery, idempotencyKey: "verified-point" };
  const expired = await createFirstPartyCheckout({ ...input, replayOnly: true }, deps);
  assert.equal(expired.error?.code, "delivery_pin_invalid");
  assert.equal(deps.provider.created.length, 0);
  const first = await createFirstPartyCheckout(input, deps);
  assert.equal(first.ok, true);
  const replay = await createFirstPartyCheckout({ ...input, replayOnly: true }, deps);
  assert.deepEqual(replay, first);
  const wrongKey = await createFirstPartyCheckout({ ...input, idempotencyKey: "other-key", replayOnly: true }, deps);
  assert.equal(wrongKey.error?.code, "delivery_pin_invalid");
  const samePoint = await createFirstPartyCheckout({ ...input, idempotencyKey: "same-point" }, deps);
  assert.equal(samePoint.value?.checkoutToken, first.value.checkoutToken);
  assert.equal(samePoint.value?.redirectUrl, first.value.redirectUrl);
  const moved = await createFirstPartyCheckout({ ...input, idempotencyKey: "moved-point",
    delivery: { ...delivery, pin: { ...delivery.pin, latitude: -6.81 } },
  }, deps);
  assert.equal(moved.error?.code, "pending_reconciliation");
  assert.equal(deps.provider.created.length, 1);
  assert.equal(activeReserved(deps), 2);
});

test("manual delivery does not claim a city benefit without destination verification", async () => {
  const deps = makeDeps();
  deps.repos.shipping = { authorize: async () => ({ policy: "free_promotional", amount: 0 }) };
  const delivery = { address: "Jl. Fixture No. 1", city: "Kota Bandung", postalCode: "16911", phone: "080000000000" };
  const result = await createFirstPartyCheckout({ ...INPUT, delivery, requireApprovedShipping: true, verifiedCityCoverage: false }, deps);
  assert.equal(result.error?.code, "shipping_unavailable");
  assert.equal(deps.provider.created.length, 0);
  assert.equal(activeReserved(deps), 0);
});
