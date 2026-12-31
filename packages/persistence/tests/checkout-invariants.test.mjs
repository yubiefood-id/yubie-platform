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
import { PostgresShippingQuoteRepository, PostgresTransactionManager, closeDatabase, createDatabase } from "../dist/index.js";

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
      if (this.mode === "reject") {
        return { ok: false, error: { code: "validation", message: "refused", retryable: false, requestId: "p" } };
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
    const first = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: principal, idempotencyKey: "a-1" }, deps);
    const second = await createFirstPartyCheckout({ ...CART, idempotencyPrincipal: principal, idempotencyKey: "a-2" }, deps);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.value.checkoutToken, first.value.checkoutToken);
    const intents = await database.client`SELECT count(*)::int AS n FROM order_payments WHERE principal_key = ${principal}`;
    assert.equal(intents[0].n, 1, "A: one unresolved intent");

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

/**
 * COM-01 (migration 0027): shipping_quotes.order_id REFERENCES orders(id) and
 * the constraint is not deferrable, so a quote can be consumed only once its
 * order row exists. Checkout claims the quote inside TX1. Every case below
 * drives the real use case against PostgreSQL with a stored server quote and
 * NO pre-existing order row, then reads the persisted end state.
 */
test("Postgres checkout claims the stored shipping quote only once the order row exists", { skip: !databaseUrl }, async (t) => {
  const { testUrl, dbName } = await createIsolatedDatabase();
  await applyMigrations(testUrl);
  const database = createDatabase(testUrl);
  const tx = new PostgresTransactionManager(database);
  const provider = makeProvider();
  const clock = new FixedClock(NOW);
  const ids = new SequentialIdGenerator();
  const deps = { tx, provider, clock, ids };
  const quotes = new PostgresShippingQuoteRepository(database);
  const DELIVERY = { phone: "+6281234567890", address: "Jl. Contoh No. 1", city: "Bandung", postalCode: "40111" };
  const QUOTE_CART = {
    lines: CART.lines,
    customerEmail: "quote-fk@example.com",
    successReturnUrl: CART.successReturnUrl,
    cancelReturnUrl: CART.cancelReturnUrl,
    provider: "ipaymu",
  };
  const cartHash = shippingCartHash(QUOTE_CART.lines);
  const destinationHash = shippingDestinationHash(DELIVERY);
  const quoteRow = async (id) => ({ ...(await database.client`SELECT status, order_id, consumed_at IS NOT NULL AS consumed FROM shipping_quotes WHERE id = ${id}`)[0] });
  /** What a refused quote must leave untouched: orders, and this principal's intents. */
  const snapshot = async (principal) => ({
    orders: (await database.client`SELECT count(*)::int AS n FROM orders`)[0].n,
    payments: (await database.client`SELECT count(*)::int AS n FROM order_payments WHERE principal_key = ${principal}`)[0].n,
  });
  const checkout = async (shipping, principal, idempotencyKey, transactionManager = tx) => {
    try {
      return await createFirstPartyCheckout(
        { ...QUOTE_CART, delivery: DELIVERY, idempotencyPrincipal: principal, idempotencyKey, ...shipping }, { ...deps, tx: transactionManager },
      );
    } catch (error) {
      // drizzle wraps the driver error: name the PostgreSQL code and constraint.
      for (let current = error; current && typeof current === "object"; current = current.cause) {
        if (typeof current.code === "string") {
          throw new Error(`checkout threw ${current.code}${current.constraint_name ? ` (${current.constraint_name})` : ""}: ${current.message}`, { cause: error });
        }
      }
      throw error;
    }
  };
  /** A refused quote persists nothing: no order row, no intent, no claim; the quote is untouched. */
  const assertRefused = async (result, before, principal, idempotencyKey, label) => {
    assert.equal(result.ok, false, label);
    assert.equal(result.error.code, "shipping_quote_stale", label);
    assert.deepEqual(await snapshot(principal), before, `${label}: no order row and no payment intent are left behind`);
    assert.equal((await database.client`SELECT count(*)::int AS n FROM idempotency_keys WHERE idempotency_key = ${idempotencyKey}`)[0].n, 0, `${label}: the claim rolls back with the draft`);
  };
  try {
    await database.client`INSERT INTO shipping_origins (id,label,contact_name,contact_phone,address,is_active,version,created_at,updated_at)
      VALUES ('origin_com01','Gudang','Owner','0812','Jl. Gudang 1',true,1,now(),now())`;
    await database.client`INSERT INTO shipping_policy_approvals (id,policy,cities,approval_ref,approved_by,starts_at,ends_at,scope,service_coverage,cost_owner)
      VALUES ('spa_com01','free_promotional','["Bandung"]'::jsonb,'synthetic-shipping-approval','fixture','2026-10-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','whole_city','synthetic-coverage','fixture-owner')`;
    /** A real stored server quote bound to one principal and to this cart/destination. */
    const storeQuote = (id, principalKey, overrides = {}) => quotes.insert({
      id, principalKey, cartHash, destinationHash, originId: "origin_com01", parcelsDigest: "p".repeat(64),
      courierCompany: "JNE", courierServiceCode: "jne_reg", courierServiceName: "Reguler", serviceType: "standard", deliveryType: "scheduled",
      offeredAmountIdr: 22000, providerAmountIdr: 22000, subsidyAmountIdr: 0, taxAmountIdr: 0, taxPolicyVersion: "non-pkp-v1",
      currency: "IDR", status: "quoted", validUntil: "2026-10-20T00:10:00.000Z", createdAt: NOW, consumedAt: null, orderId: null, ...overrides,
    });
    /** Order, payment intent and quote for one checkout ref, as PostgreSQL stores them. */
    const storedState = async (checkoutRef) => (await database.client`
      SELECT o.id, o.status, o.shipping_amount, o.grand_total_amount, o.shipping_jsonb,
             p.amount AS payment_amount, p.status AS payment_status, p.provider_session_id,
             q.status AS quote_status, q.order_id AS quote_order_id
      FROM orders o
      JOIN order_payments p ON p.order_id = o.id
      JOIN shipping_quotes q ON q.order_id = o.id
      WHERE o.checkout_ref = ${checkoutRef}`)[0];

    await t.test("courier: the selected stored quote prices the order and is consumed by it", async () => {
      const principal = guest(11);
      await storeQuote("sq_courier", principal);
      let seenFromOutsideTransaction = null;
      const observedTx = {
        run(operation, work) {
          return tx.run(operation, async (repos) => {
            if (operation === "checkout.draft" && repos.shippingQuotes) {
              const consume = repos.shippingQuotes.consume.bind(repos.shippingQuotes);
              repos.shippingQuotes.consume = async (quoteId, orderId, now) => {
                // Read through a second pooled connection, outside the transaction.
                const [row] = await database.client`SELECT count(*)::int AS n FROM orders WHERE id = ${orderId}`;
                seenFromOutsideTransaction = row.n;
                return consume(quoteId, orderId, now);
              };
            }
            return work(repos);
          });
        },
      };
      const result = await checkout({ shippingQuoteId: "sq_courier" }, principal, "fk-courier", observedTx);
      assert.equal(result.ok, true);
      assert.equal(result.value.shippingAmount, 22000);
      assert.equal(result.value.totalAmount, 57000);
      assert.equal(seenFromOutsideTransaction, 0, "the draft row written for the claim is invisible until COMMIT");
      const state = await storedState(result.value.checkoutRef);
      assert.ok(state, "the order, its payment intent and the consumed quote are bound to one another");
      assert.equal(state.status, "pending_payment");
      assert.equal(state.shipping_amount, 22000);
      assert.equal(state.grand_total_amount, 57000);
      assert.equal(state.shipping_jsonb.policy, "courier");
      assert.equal(state.shipping_jsonb.quoteId, "sq_courier");
      assert.equal(state.payment_amount, 57000);
      assert.equal(state.payment_status, "pending");
      assert.equal(state.provider_session_id, `sess-${result.value.checkoutRef}`);
      assert.equal(state.quote_status, "consumed");
      assert.equal(state.quote_order_id, state.id);
      const audit = await database.client`SELECT count(*)::int AS n FROM audit_events WHERE action = 'order.draft_created' AND resource_id = ${state.id}`;
      const outbox = await database.client`SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'order.draft_created' AND aggregate_id = ${state.id}`;
      assert.equal(audit[0].n, 1, "one audit row");
      assert.equal(outbox[0].n, 1, "one outbox row");
    });

    await t.test("subsidized free quote: consumed by the free-shipping order that carries it", async () => {
      const principal = guest(12);
      await storeQuote("sq_subsidized", principal, { offeredAmountIdr: 0, providerAmountIdr: 9000, subsidyAmountIdr: 9000, taxPolicyVersion: "free-subsidy-v1" });
      const result = await checkout({ requireApprovedShipping: true }, principal, "fk-subsidized");
      assert.equal(result.ok, true);
      assert.equal(result.value.shippingAmount, 0);
      assert.equal(result.value.totalAmount, 35000);
      const state = await storedState(result.value.checkoutRef);
      assert.ok(state, "the order, its payment intent and the consumed quote are bound to one another");
      assert.equal(state.status, "pending_payment");
      assert.equal(state.shipping_amount, 0);
      assert.equal(state.grand_total_amount, 35000);
      assert.equal(state.shipping_jsonb.policy, "free_promotional");
      assert.equal(state.shipping_jsonb.quoteId, "sq_subsidized");
      assert.equal(state.shipping_jsonb.subsidyAmountIdr, 9000);
      assert.equal(state.payment_amount, 35000);
      assert.equal(state.quote_status, "consumed");
      assert.equal(state.quote_order_id, state.id);
    });

    await t.test("expired quote: refused with a re-quote prompt, nothing persisted", async () => {
      const principal = guest(13);
      await storeQuote("sq_expired", principal, { validUntil: "2026-10-19T23:59:59.000Z" });
      const before = await snapshot(principal);
      const result = await checkout({ shippingQuoteId: "sq_expired" }, principal, "fk-expired");
      await assertRefused(result, before, principal, "fk-expired", "expired");
      assert.deepEqual(await quoteRow("sq_expired"), { status: "quoted", order_id: null, consumed: false }, "expired: the quote is not consumed");
    });

    await t.test("already consumed: a quote spent by an earlier attempt is not reused", async () => {
      const principal = guest(14);
      await storeQuote("sq_spent", principal);
      provider.mode = "reject";
      const spent = await checkout({ shippingQuoteId: "sq_spent" }, principal, "fk-spent-1");
      provider.mode = "ok";
      assert.equal(spent.ok, false, "the provider refused the first attempt; nobody was charged");
      const first = (await database.client`SELECT q.order_id, o.status AS order_status FROM shipping_quotes q JOIN orders o ON o.id = q.order_id WHERE q.id = 'sq_spent'`)[0];
      assert.equal(first.order_status, "cancelled");
      const before = await snapshot(principal);
      const retry = await checkout({ shippingQuoteId: "sq_spent" }, principal, "fk-spent-2");
      await assertRefused(retry, before, principal, "fk-spent-2", "already consumed");
      assert.deepEqual(await quoteRow("sq_spent"), { status: "consumed", order_id: first.order_id, consumed: true }, "already consumed: still bound to the first attempt");
    });

    await t.test("foreign quote: one bound to another principal or cart is refused", async () => {
      const principal = guest(16);
      await storeQuote("sq_foreign", guest(15));
      await storeQuote("sq_other_cart", principal, { cartHash: shippingCartHash([{ productId: "flour", sizeId: "250g", quantity: 2 }]) });
      const before = await snapshot(principal);
      for (const [quoteId, label] of [["sq_foreign", "another principal"], ["sq_other_cart", "another cart"]]) {
        const result = await checkout({ shippingQuoteId: quoteId }, principal, `fk-${quoteId}`);
        await assertRefused(result, before, principal, `fk-${quoteId}`, label);
        assert.deepEqual(await quoteRow(quoteId), { status: "quoted", order_id: null, consumed: false }, `${label}: the quote is not consumed`);
      }
    });
  } finally {
    await closeDatabase(database);
    await dropIsolatedDatabase(dbName);
  }
});
