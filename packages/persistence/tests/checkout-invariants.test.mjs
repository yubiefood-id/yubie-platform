import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import postgres from "postgres";
import {
  FixedClock,
  SequentialIdGenerator,
  applyIpaymuCallback,
  checkoutPrincipalKey,
  createFirstPartyCheckout,
  shippingCartHash,
  shippingDestinationHash,
} from "@yubie/application";
import { PostgresTransactionManager, closeDatabase, createDatabase } from "../dist/index.js";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");
const databaseUrl = process.env.DATABASE_URL;
const NOW = "2026-10-20T00:00:00.000Z";
const MERCHANT = "sandbox-va";

async function createIsolatedDatabase() {
  const admin = postgres(databaseUrl, { max: 1 });
  const dbName = `yubie_inv_test_${String(Date.now())}_${Math.floor(Math.random() * 10000)}`;
  await admin`CREATE DATABASE ${admin(dbName)}`;
  await admin.end();
  const url = new URL(databaseUrl);
  url.pathname = `/${dbName}`;
  return { testUrl: url.toString(), dbName };
}

async function dropIsolatedDatabase(dbName) {
  const admin = postgres(databaseUrl, { max: 1 });
  await admin`DROP DATABASE ${admin(dbName)} WITH (FORCE)`;
  await admin.end();
}

async function applyMigrations(url) {
  const sql = postgres(url, { max: 1 });
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  const applied = new Set((await sql`SELECT version FROM schema_migrations`).map((row) => row.version));
  for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()) {
    if (applied.has(file)) continue;
    const body = readFileSync(join(migrationsDir, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`INSERT INTO schema_migrations (version) VALUES (${file})`;
    });
  }
  await sql.end();
}

function guest(n) {
  return checkoutPrincipalKey({ guestToken: String(n).padStart(43, "i") });
}

function makeProvider() {
  return {
    created: [],
    mode: "ok",
    async createPaymentSession(input) {
      this.created.push(input);
      if (this.mode === "timeout") {
        return { ok: false, error: { code: "timeout", message: "timed out", retryable: true, requestId: "p" } };
      }
      return {
        ok: true,
        value: {
          provider: "ipaymu",
          providerSessionId: `sess-${input.referenceId}`,
          redirectUrl: `https://sandbox.example/pay/${input.referenceId}`,
          rawStatus: "ACTIVE",
          expiresAt: null,
        },
      };
    },
    async getPaymentSession() { return { ok: true, value: null }; },
    async cancelPaymentSession() { return { ok: true, value: { accepted: false } }; },
  };
}

const CART = {
  lines: [{ productId: "flour", sizeId: "250g", quantity: 1 }],
  customerEmail: "invariants@example.com",
  successReturnUrl: "https://staging.example/checkout/success",
  cancelReturnUrl: "https://staging.example/checkout/cancel",
  inventoryMode: "lots",
  provider: "ipaymu",
};

test("Postgres invariants A, B, C, and E", { skip: !databaseUrl }, async () => {
  const { testUrl, dbName } = await createIsolatedDatabase();
  await applyMigrations(testUrl);
  const database = createDatabase(testUrl);
  const tx = new PostgresTransactionManager(database);
  const provider = makeProvider();
  const clock = new FixedClock(NOW);
  const ids = new SequentialIdGenerator();
  const deps = { tx, provider, clock, ids };
  try {
    await database.client`
      INSERT INTO inventory_lots (id, product_id, size_id, lot_code, quantity_on_hand, expiry_date, status, released_at, release_reason, created_at, updated_at)
      VALUES ('lot_inv', 'flour', '250g', 'INV', 100, DATE '2027-06-30', 'released', ${NOW}, 'coa', ${NOW}, ${NOW})
    `;

    await database.client`UPDATE inventory_lots SET qc_approval_ref='synthetic-qc' WHERE status='released'`;
    await database.client`INSERT INTO inventory_sku_policies(product_id,size_id,version,components,approval_ref,approved_by,approved_at) VALUES('flour','250g',1,'[{"productId":"flour","sizeId":"250g","quantity":1}]'::jsonb,'synthetic-packaging','fixture',now()) ON CONFLICT DO NOTHING`;

    // A — one principal and one cart, two submits: one intent.
    const principal = guest(1);
    const delivery = { phone: "080000000000", address: "Jl. Fixture No. 1", city: "Kota Bandung", pin: { latitude: -6.81, longitude: 107.61 } };
    const first = await createFirstPartyCheckout({ ...CART, delivery, idempotencyPrincipal: principal, idempotencyKey: "a-1" }, deps);
    const second = await createFirstPartyCheckout({ ...CART, delivery, idempotencyPrincipal: principal, idempotencyKey: "a-2" }, deps);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.value.checkoutToken, first.value.checkoutToken);
    const intents = await database.client`SELECT count(*)::int AS n FROM order_payments WHERE principal_key = ${principal}`;
    assert.equal(intents[0].n, 1, "A: one unresolved intent");
    const [snapshot] = await database.client`SELECT delivery_jsonb FROM orders WHERE checkout_ref = ${first.value.checkoutRef}`;
    assert.deepEqual(snapshot.delivery_jsonb, {
      phone: delivery.phone, address: delivery.address, city: delivery.city,
    }, "checkouts without coordinate bookings retain delivery text only");

    // Verify a real quote is consumed and the needed coordinates survive the insert.
    const quotedOrigin = { latitude: -6.8, longitude: 107.6 };
    const courierPrincipal = guest(81);
    const quoteId = "sq_coordinate_fixture";
    await database.client`
      INSERT INTO shipping_origins (id,label,contact_name,contact_phone,address,latitude,longitude,version,created_at,updated_at)
      VALUES ('origin_fixture','Fixture warehouse','Fixture', '080000000000', 'Jl. Gudang Fixture',
        ${quotedOrigin.latitude}, ${quotedOrigin.longitude}, 1, ${NOW}, ${NOW})
    `;
    await tx.run("checkout.coordinate-quote-fixture", async repos => {
      const inserted = await repos.shippingQuotes.insert({
        id: quoteId, principalKey: courierPrincipal, cartHash: shippingCartHash(CART.lines), destinationHash: shippingDestinationHash(delivery),
        originId: "origin_fixture", quotedOrigin, parcelsDigest: "a".repeat(64),
        courierCompany: "JNE", courierServiceCode: "reg", courierServiceName: null, serviceType: null, deliveryType: "scheduled",
        offeredAmountIdr: 12000, providerAmountIdr: 12000, subsidyAmountIdr: 0, taxAmountIdr: 0,
        taxPolicyVersion: "non-pkp-v1", currency: "IDR", status: "quoted", validUntil: "2026-10-20T00:20:00.000Z",
        createdAt: NOW, consumedAt: null, orderId: null,
      });
      assert.equal(inserted.ok, true);
    });
    const courier = await createFirstPartyCheckout({
      ...CART, delivery, idempotencyPrincipal: courierPrincipal, idempotencyKey: "coordinate-quote",
      shippingQuoteId: quoteId, requireApprovedShipping: true, verifiedCityCoverage: false,
    }, deps);
    assert.equal(courier.ok, true, JSON.stringify(courier.error));
    assert.equal(courier.value.shippingAmount, 12000);
    const [coordinateOrder] = await database.client`
      SELECT o.delivery_jsonb, q.status, q.quoted_origin FROM orders o
      JOIN shipping_quotes q ON q.order_id=o.id WHERE q.id=${quoteId}
    `;
    assert.deepEqual(coordinateOrder.delivery_jsonb.pin, delivery.pin);
    assert.deepEqual(coordinateOrder.quoted_origin, quotedOrigin);
    assert.equal(coordinateOrder.status, "consumed");

    // B — leaked codes grant no discount; the authorized grand total is one iPaymu line.
    const promo = await createFirstPartyCheckout({
      ...CART,
      promoCode: "YUBIE15",
      idempotencyPrincipal: guest(2),
      idempotencyKey: "b-1",
    }, deps);
    assert.equal(promo.ok, false);
    assert.equal(promo.error.code, "forbidden");
    const fullPrice = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: guest(2), idempotencyKey: "b-2" }, deps);
    assert.equal(fullPrice.ok, true);
    assert.equal(fullPrice.value.totalAmount, 35000);
    const sent = provider.created.find((item) => item.referenceId === fullPrice.value.checkoutRef);
    assert.equal(sent.amount, 35000);
    assert.equal(sent.items.length, 1);
    assert.equal(sent.items[0].netUnitAmount, 35000);
    const stored = await database.client`SELECT amount FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE o.checkout_ref = ${fullPrice.value.checkoutRef}`;
    assert.equal(stored[0].amount, 35000);

    // C — timeout keeps the reservation and a retry does not open a second session.
    provider.mode = "timeout";
    const before = provider.created.length;
    const timedOut = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: guest(3), idempotencyKey: "c-1" }, deps);
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error.retryable, true);
    provider.mode = "ok";
    const retried = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: guest(3), idempotencyKey: "c-2" }, deps);
    assert.equal(retried.ok, false);
    assert.equal(retried.error.code, "pending_reconciliation");
    assert.equal(provider.created.length, before + 1, "C: no second provider session");
    const held = await database.client`SELECT coalesce(sum(quantity), 0)::int AS q FROM inventory_reservations WHERE status = 'active' AND order_id IN (SELECT id FROM orders WHERE customer_email = 'invariants@example.com')`;
    assert.ok(held[0].q >= 3, "C: timed-out stock stays reserved");

    // E — only a matching authoritative success marks paid.
    const payable = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: guest(4), idempotencyKey: "e-1" }, deps);
    assert.equal(payable.ok, true);
    const ref = payable.value.checkoutRef;
    const amount = payable.value.totalAmount;
    const sessionId = `sess-${ref}`;
    const orderStatus = async () => (await database.client`SELECT status FROM orders WHERE checkout_ref = ${ref}`)[0].status;

    const rejected = [
      ["wrong merchant", { merchant: "other-va" }],
      ["wrong amount", { amount: amount - 1 }],
      ["wrong currency", { currency: "USD" }],
      ["wrong session", { sessionId: "sess-other" }],
      ["other reference on the transaction check", { authoritativeReferenceId: "co_other" }],
      ["other amount on the transaction check", { authoritativeAmount: amount - 1 }],
    ];
    for (const [name, patch] of rejected) {
      const result = await applyIpaymuCallback({
        referenceId: ref,
        merchant: MERCHANT,
        expectedMerchant: MERCHANT,
        amount,
        currency: "IDR",
        authoritativeStatus: "succeeded",
        authoritativeReferenceId: ref,
        authoritativeAmount: amount,
        trxId: "50",
        sessionId,
        dedupeKey: `reject:${name}`,
        ...patch,
      }, deps);
      assert.equal(result.result, "rejected", name);
      assert.equal(await orderStatus(), "pending_payment", name);
    }

    const unsettled = await applyIpaymuCallback({
      referenceId: ref,
      merchant: MERCHANT,
      expectedMerchant: MERCHANT,
      amount,
      authoritativeStatus: null,
      authoritativeReferenceId: null,
      authoritativeAmount: null,
      trxId: "100",
      sessionId,
      dedupeKey: "status-6",
      payloadHash: "a".repeat(64),
    }, deps);
    assert.equal(unsettled.result, "pending", "status 6 stays unsettled");
    assert.equal(await orderStatus(), "pending_payment");

    const paidInput = {
      referenceId: ref,
      merchant: MERCHANT,
      expectedMerchant: MERCHANT,
      amount,
      authoritativeStatus: "succeeded",
      authoritativeReferenceId: ref,
      authoritativeAmount: amount,
      trxId: "100",
      sessionId,
      dedupeKey: "paid-after-crash",
      payloadHash: "a".repeat(64),
    };
    const crashTx = {
      run(operation, work) {
        return tx.run(operation, async (repos) => {
          const save = repos.payments.save.bind(repos.payments);
          repos.payments.save = async (payment) => {
            if (payment.status === "succeeded") throw new Error("simulated crash before commit");
            return save(payment);
          };
          return work(repos);
        });
      },
    };
    const crashed = await applyIpaymuCallback(paidInput, { ...deps, tx: crashTx });
    assert.equal(crashed.result, "unavailable");
    assert.equal(await orderStatus(), "pending_payment");
    const rolledBackInbox = await database.client`SELECT count(*)::int AS n FROM webhook_inbox WHERE provider = 'ipaymu' AND delivery_id = ${paidInput.dedupeKey}`;
    assert.equal(rolledBackInbox[0].n, 0, "the inbox append rolls back with a failed transition");
    const rolledBackEvent = await database.client`SELECT count(*)::int AS n FROM payment_events WHERE dedupe_key = ${paidInput.dedupeKey}`;
    assert.equal(rolledBackEvent[0].n, 0, "the payment event rolls back with a failed transition");

    const returnedErrorTx = {
      run(operation, work) {
        return tx.run(operation, async (repos) => {
          repos.audit.append = async () => ({ ok: false, error: { code: "unavailable", message: "injected returned failure", retryable: true, requestId: "test" } });
          return work(repos);
        });
      },
    };
    assert.equal((await applyIpaymuCallback(paidInput, { ...deps, tx: returnedErrorTx })).result, "unavailable");
    assert.equal(await orderStatus(), "pending_payment", "returned audit error rolls back payment and order writes");
    assert.equal((await database.client`SELECT count(*)::int AS n FROM webhook_inbox WHERE provider = 'ipaymu' AND delivery_id = ${paidInput.dedupeKey}`)[0].n, 0);

    const paid = await applyIpaymuCallback(paidInput, deps);
    assert.equal(paid.result, "applied");
    assert.equal(await orderStatus(), "paid");

    const replay = await applyIpaymuCallback(paidInput, deps);
    assert.equal(replay.result, "duplicate");
    const consumed = await database.client`SELECT count(*)::int AS n FROM inventory_reservations r JOIN orders o ON o.id = r.order_id WHERE o.checkout_ref = ${ref} AND r.status = 'consumed'`;
    assert.equal(consumed[0].n, 1, "replay does not consume stock again");

    // A real late capture must be visible to finance, without reviving an
    // order whose stock may already have been sold to somebody else.
    const lateOrder = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: guest(5), idempotencyKey: "late-1" }, deps);
    assert.equal(lateOrder.ok, true);
    const lateInput = { ...paidInput, referenceId: lateOrder.value.checkoutRef, sessionId: `sess-${lateOrder.value.checkoutRef}`, trxId: "201", dedupeKey: "late-expired" };
    await applyIpaymuCallback({ ...lateInput, authoritativeReferenceId: lateInput.referenceId, authoritativeStatus: "expired" }, deps);
    lateInput.authoritativeReferenceId = lateInput.referenceId;
    lateInput.dedupeKey = "late-captured";
    const beforeLateStock = (await database.client`SELECT quantity_on_hand FROM inventory_lots WHERE id = 'lot_inv'`)[0].quantity_on_hand;
    const failedExceptionTx = {
      run(operation, work) {
        return tx.run(operation, async (repos) => {
          const enqueue = repos.outbox.enqueue.bind(repos.outbox);
          repos.outbox.enqueue = async (event) => {
            if (event.eventType === "payment.exception") throw new Error("simulated outbox failure");
            return enqueue(event);
          };
          return work(repos);
        });
      },
    };
    assert.equal((await applyIpaymuCallback(lateInput, { ...deps, tx: failedExceptionTx })).result, "unavailable");
    const failedRows = await database.client`SELECT reconciliation_state FROM order_payments p JOIN orders o ON p.order_id = o.id WHERE o.checkout_ref = ${lateInput.referenceId}`;
    assert.notEqual(failedRows[0].reconciliation_state, "late_success_after_terminal");
    const rolledBackExceptionInbox = await database.client`SELECT count(*)::int AS n FROM webhook_inbox WHERE provider = 'ipaymu' AND delivery_id = ${lateInput.dedupeKey}`;
    assert.equal(rolledBackExceptionInbox[0].n, 0);
    const late = await applyIpaymuCallback(lateInput, deps);
    assert.equal(late.result, "exception");
    const exceptionRows = await database.client`SELECT p.id, p.status, p.reconciliation_state, o.status AS order_status FROM order_payments p JOIN orders o ON p.order_id = o.id WHERE o.checkout_ref = ${lateInput.referenceId}`;
    assert.equal(exceptionRows[0].status, "expired");
    assert.equal(exceptionRows[0].order_status, "cancelled");
    assert.equal(exceptionRows[0].reconciliation_state, "late_success_after_terminal");
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => applyIpaymuCallback(lateInput, deps)));
    assert.equal(outcomes.every((result) => result.result === "duplicate"), true);
    const exceptionOutbox = await database.client`SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'payment.exception' AND aggregate_id = ${exceptionRows[0].id}`;
    const exceptionAudit = await database.client`SELECT count(*)::int AS n FROM audit_events WHERE action = 'payment.exception' AND resource_id = ${exceptionRows[0].id}`;
    assert.equal(exceptionOutbox[0].n, 1);
    assert.equal(exceptionAudit[0].n, 1, "failed transaction audit rolled back too");
    assert.equal((await database.client`SELECT quantity_on_hand FROM inventory_lots WHERE id = 'lot_inv'`)[0].quantity_on_hand, beforeLateStock);
  } finally {
    await closeDatabase(database);
    await dropIsolatedDatabase(dbName);
  }
});
