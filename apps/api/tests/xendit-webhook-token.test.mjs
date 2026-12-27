import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest, setAppContext } from "../dist/index.js";
import {
  AllowlistAttributionPolicy,
  CryptoSessionTokenService,
  FixedClock,
  InMemoryAuditRepository,
  InMemoryIdempotencyRepository,
  InMemoryMarketplaceListingRepository,
  InMemoryOrderRepository,
  InMemoryOutboundIntentRepository,
  InMemoryOutboxRepository,
  InMemoryPaymentEventRepository,
  InMemoryPaymentRepository,
  InMemorySessionRepository,
  InMemoryTransactionManager,
  InMemoryUserRepository,
  InMemoryWebhookInboxRepository,
  InMemoryWhatsAppIntentRepository,
  SequentialIdGenerator,
} from "@yubie/application";
import { DefaultRedirectAllowlistPolicy } from "@yubie/integrations";

/*
 * COM-02 (ports PR #114). The Xendit route compares the x-callback-token header
 * with the configured token. The header is caller-controlled and may carry any
 * Latin-1 character. Before this change a header with the same number of code
 * units as the configured token and one non-ASCII character threw out of the
 * request instead of answering 401. Xendit is inactive (ADR-013): this test
 * exercises the route with in-memory state and no provider. It is not gate A03
 * evidence, which needs a real iPaymu sandbox.
 */

const NOW = "2026-12-01T00:00:00.000Z";
const TOKEN = "webhook-secret";
const AMOUNT = 70000;

const orders = new InMemoryOrderRepository();
const payments = new InMemoryPaymentRepository();
const paymentEvents = new InMemoryPaymentEventRepository();
const audit = new InMemoryAuditRepository();
const outbox = new InMemoryOutboxRepository();

const provider = {
  async createPaymentSession() {
    throw new Error("webhook token test must not create a session");
  },
  async getPaymentSession() {
    throw new Error("a rejected or completing callback must not poll the provider");
  },
  async cancelPaymentSession() {
    return { ok: true, value: { accepted: false } };
  },
};

setAppContext({
  listings: new InMemoryMarketplaceListingRepository([]),
  whatsapp: new InMemoryWhatsAppIntentRepository(),
  outbound: new InMemoryOutboundIntentRepository(),
  allowlist: new DefaultRedirectAllowlistPolicy(),
  attribution: new AllowlistAttributionPolicy(),
  clock: new FixedClock(NOW),
  ids: new SequentialIdGenerator(),
  healthProbe: { async check() { return { ok: true, value: { ready: true } }; } },
  releaseSha: "xendit-webhook-token-test",
  orders,
  payments,
  paymentEvents,
  users: new InMemoryUserRepository(),
  authSessions: new InMemorySessionRepository(),
  tokens: new CryptoSessionTokenService(),
  paymentMode: "xendit",
  paymentProvider: provider,
  webhookToken: TOKEN,
  xenditBusinessId: "biz-1",
  inventoryMode: "lots",
  appOrigin: "https://yubiefood.com",
  verifier: null,
  googleClientId: null,
  tx: new InMemoryTransactionManager({
    orders,
    payments,
    paymentEvents,
    audit,
    outbox,
    idempotency: new InMemoryIdempotencyRepository(),
    inbox: new InMemoryWebhookInboxRepository(),
  }),
});

let sequence = 0;

/** A pending order and its Xendit payment, with ids no other test in this file uses. */
async function seedPendingPayment() {
  sequence += 1;
  const suffix = sequence.toString(36);
  const orderId = `ord_token_${suffix}`;
  const paymentId = `pay_token_${suffix}`;
  await orders.save({
    id: orderId,
    checkoutRef: `co_token_${suffix}`,
    checkoutPublicToken: `t${suffix}`.padEnd(32, "0"),
    status: "pending_payment",
    userId: null,
    customerEmail: "buyer@example.com",
    customerName: null,
    delivery: null,
    currency: "IDR",
    totals: { subtotalAmount: AMOUNT, shippingAmount: 0, discountAmount: 0, taxAmount: 0, grandTotalAmount: AMOUNT },
    totalAmount: AMOUNT,
    shipping: { policy: "free_promotional", amount: 0 },
    lines: [],
    createdAt: NOW,
    updatedAt: NOW,
  });
  await payments.save({
    id: paymentId,
    orderId,
    provider: "xendit",
    providerSessionId: `ps_token_${suffix}`,
    redirectUrl: "https://xen.to/token-test",
    currency: "IDR",
    amount: AMOUNT,
    status: "pending",
    expiresAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return { orderId, paymentId, body: completedCallback(suffix) };
}

function completedCallback(suffix) {
  // Official payment-session webhook shape (verified 2026-10).
  return {
    event: "payment_session.completed",
    business_id: "biz-1",
    created: NOW,
    data: {
      payment_session_id: `ps_token_${suffix}`,
      reference_id: `co_token_${suffix}`,
      status: "COMPLETED",
      currency: "IDR",
      amount: AMOUNT,
      payment_id: `pay_provider_${suffix}`,
    },
  };
}

function post(body, callbackToken) {
  return handleRequest(new Request("https://api.yubiefood.com/v1/webhooks/xendit/payment-session", {
    method: "POST",
    headers: { "content-type": "application/json", ...(callbackToken === null ? {} : { "x-callback-token": callbackToken }) },
    body: JSON.stringify(body),
  }));
}

/** Everything a callback could change, read through the repository API. */
async function durableState(orderId, paymentId) {
  const order = await orders.findById(orderId);
  const payment = await payments.findById(paymentId);
  return {
    orderStatus: order.value?.status ?? null,
    orderUpdatedAt: order.value?.updatedAt ?? null,
    paymentStatus: payment.value?.status ?? null,
    paymentUpdatedAt: payment.value?.updatedAt ?? null,
    paymentEvents: (await paymentEvents.listForPayment(paymentId)).value,
    audit: [...audit.events],
    outbox: [...outbox.events],
  };
}

const REJECTED_TOKENS = [
  ["wrong ASCII token of the same length", "webhook-secreT"],
  ["wrong ASCII token of a different length", "wrong"],
  ["non-ASCII token of the same length: threw out of the request before this change", "webhook-sécret"],
  ["non-ASCII token that differs from the configured token in its first code unit only", "Wébhook-secret"],
  ["absent token", null],
];

for (const [label, callbackToken] of REJECTED_TOKENS) {
  test(`x-callback-token rejected with 401 and no durable change: ${label}`, async () => {
    const { orderId, paymentId, body } = await seedPendingPayment();
    const before = await durableState(orderId, paymentId);

    const response = await post(body, callbackToken);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: false, code: "invalid_callback_token" });
    assert.deepEqual(await durableState(orderId, paymentId), before);
  });
}

test("a rejected callback leaves the inbox untouched: the same delivery is applied once authenticated, and its replay is a duplicate", async () => {
  const { orderId, paymentId, body } = await seedPendingPayment();
  const before = await durableState(orderId, paymentId);

  // Same number of code units as the configured token, one non-ASCII character.
  const rejected = await post(body, "webhook-sécret");
  assert.equal(rejected.status, 401);
  assert.deepEqual(await durableState(orderId, paymentId), before);

  // Had the rejected attempt recorded the delivery, this would answer "duplicate".
  const applied = await post(body, TOKEN);
  assert.equal(applied.status, 200);
  assert.deepEqual((await applied.json()).data, { result: "applied" });
  const afterApply = await durableState(orderId, paymentId);
  assert.equal(afterApply.orderStatus, "paid");
  assert.equal(afterApply.paymentStatus, "succeeded");
  assert.equal(afterApply.paymentEvents.length, 1);
  assert.equal(afterApply.audit.length, 1);
  assert.equal(afterApply.outbox.length, 1);

  const replay = await post(body, TOKEN);
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).data, { result: "duplicate" });
  assert.deepEqual(await durableState(orderId, paymentId), afterApply);
});
