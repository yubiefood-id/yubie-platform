import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest, setAppContext } from "../dist/index.js";
import { issueCustomerPinToken } from "../dist/customer-security.js";
import {
  AllowlistAttributionPolicy,
  CryptoSessionTokenService,
  FixedClock,
  InMemoryAuditRepository,
  InMemoryGrowthRepository,
  InMemoryIdempotencyRepository,
  InMemoryInventoryRepository,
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

const stubProvider = {
  created: 0,
  mode: "ok",
  sessionStatus: "ACTIVE",
  async createPaymentSession(input) {
    this.created += 1;
    if (this.mode === "reject") return { ok: false, error: { code: "validation", message: "rejected", retryable: false, requestId: "x" } };
    if (this.mode === "timeout") return { ok: false, error: { code: "timeout", message: "socket", retryable: true, requestId: "x" } };
    return { ok: true, value: { provider: "xendit", providerSessionId: `ps_${input.referenceId}`, redirectUrl: "https://xen.to/trust", rawStatus: "ACTIVE", expiresAt: "2026-01-02T00:00:00.000Z" } };
  },
  async getPaymentSession(providerSessionId) {
    return { ok: true, value: { provider: "xendit", providerSessionId, redirectUrl: "https://xen.to/trust", rawStatus: this.sessionStatus, expiresAt: null } };
  },
  async cancelPaymentSession() { return { ok: true, value: { accepted: true } }; },
};

const stubVerifier = {
  async verify() {
    return { ok: true, value: { sub: "trust-sub", email: "trust@yubiefood.com", name: "Trust", picture: null, emailVerified: true } };
  },
};

function buildContext() {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository();
  const paymentEvents = new InMemoryPaymentEventRepository();
  const audit = new InMemoryAuditRepository();
  const inventory = new InMemoryInventoryRepository();
  inventory.seedLot({ id: "lot_trust", productId: "flour", sizeId: "250g", lotCode: "TRUST", quantityOnHand: 1000, expiryDate: "2027-06-30", status: "released", releasedAt: "2026-01-01T00:00:00.000Z", releaseReason: "fixture", createdAt: "2026-01-01T00:00:00.000Z" });
  return {
    listings: new InMemoryMarketplaceListingRepository([]),
    whatsapp: new InMemoryWhatsAppIntentRepository(),
    outbound: new InMemoryOutboundIntentRepository(),
    allowlist: new DefaultRedirectAllowlistPolicy(),
    attribution: new AllowlistAttributionPolicy(),
    clock: new FixedClock("2026-01-01T00:00:00.000Z"),
    ids: new SequentialIdGenerator(),
    healthProbe: { async check() { return { ok: true, value: { ready: true } }; } },
    releaseSha: "trust-test",
    orders,
    payments,
    paymentEvents,
    users: new InMemoryUserRepository(),
    authSessions: new InMemorySessionRepository(),
    tokens: new CryptoSessionTokenService(),
    paymentMode: "xendit",
    paymentProvider: stubProvider,
    webhookToken: "webhook-secret",
    xenditBusinessId: "biz-1",
    inventoryMode: "lots",
    appOrigin: "https://yubiefood.com",
    verifier: stubVerifier,
    googleClientId: "trust-client-id.apps.googleusercontent.com",
    tx: new InMemoryTransactionManager({
      orders,
      payments,
      paymentEvents,
      audit,
      outbox: new InMemoryOutboxRepository(),
      idempotency: new InMemoryIdempotencyRepository(),
      inbox: new InMemoryWebhookInboxRepository(),
      inventory,
      growth: new InMemoryGrowthRepository(),
    }),
    inventoryRef: inventory,
    auditRef: audit,
  };
}

const MANAGED = ["API_PROXY_TOKEN", "YUBIE_ENV", "NODE_ENV", "COMMERCE_PROVIDER", "YUBIE_CHECKOUT_ADMISSION"];
const ORIGINAL = Object.fromEntries(MANAGED.map((name) => [name, process.env[name]]));

function withEnv(overrides, run) {
  for (const name of MANAGED) delete process.env[name];
  for (const [name, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[name] = value;
  }
  return run().finally(() => {
    for (const [name, value] of Object.entries(ORIGINAL)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

const post = (path, body, headers = {}) => handleRequest(new Request(`https://api.yubiefood.com${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const get = (path, headers = {}) => handleRequest(new Request(`https://api.yubiefood.com${path}`, { headers }));

const checkoutBody = { lines: [{ productId: "flour", sizeId: "250g", quantity: 1 }], customerEmail: "trust@example.com" };

test("web-proxy routes require the proxy token (constant-time) outside local envs", async () => {
  await withEnv({ API_PROXY_TOKEN: "hop-secret", YUBIE_ENV: "staging" }, async () => {
    setAppContext(buildContext());
    const missing = await get("/v1/catalog");
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).code, "PROXY_UNAUTHORIZED");

    const wrong = await get("/v1/catalog", { "x-api-proxy-token": "hop-secretx" });
    assert.equal(wrong.status, 401);

    const good = await get("/v1/catalog", { "x-api-proxy-token": "hop-secret" });
    assert.equal(good.status, 200);
  });
});

test("public routes bypass the proxy gate; the webhook uses provider auth instead", async () => {
  await withEnv({ API_PROXY_TOKEN: "hop-secret", YUBIE_ENV: "staging" }, async () => {
    setAppContext(buildContext());
    for (const path of ["/healthz", "/readyz"]) {
      const response = await get(path);
      assert.equal(response.status, 200, `${path} stays public`);
    }

    // No proxy token header at all — the webhook must still reach its OWN
    // authentication (401 from callback-token verification, not the gate).
    const webhook = await post("/v1/webhooks/xendit/payment-session", { event: "payment_session.completed", data: {} }, { "x-callback-token": "wrong" });
    assert.equal(webhook.status, 401);
    assert.equal((await webhook.json()).code, "invalid_callback_token");
  });
});

test("every response returns a bounded correlation id and preserves a valid incoming id", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    setAppContext(buildContext());
    const generated = await get("/healthz", { "x-request-id": "invalid id with spaces" });
    assert.match(generated.headers.get("x-request-id") ?? "", /^req_[A-Za-z0-9_]+$/);

    const supplied = await get("/healthz", { "x-request-id": "web_checkout_123" });
    assert.equal(supplied.headers.get("x-request-id"), "web_checkout_123");

    const rejected = await get("/v1/catalog", { "x-request-id": "request_gate_456" });
    assert.equal(rejected.headers.get("x-request-id"), "request_gate_456");
  });
});

test("checkout audit evidence carries the bounded API correlation id", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    const context = buildContext();
    setAppContext(context);
    stubProvider.mode = "ok";
    const response = await post("/v1/checkouts", checkoutBody, {
      "idempotency-key": "audit-correlation-1",
      "x-request-id": "web_checkout_audit_123",
    });
    assert.equal(response.status, 201);
    assert.ok(context.auditRef.events.length > 0);
    assert.ok(context.auditRef.events.every((event) => event.actor === "checkout:web_checkout_audit_123"));
  });
});

test("missing proxy token fails closed in staging; development stays open", async () => {
  await withEnv({ YUBIE_ENV: "staging" }, async () => {
    setAppContext(buildContext());
    const response = await get("/v1/catalog");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "PROXY_NOT_CONFIGURED");
  });
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    setAppContext(buildContext());
    const response = await get("/v1/catalog");
    assert.equal(response.status, 200);
  });
});

test("oversized bodies are rejected 413 before any parsing or persistence", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    setAppContext(buildContext());
    const huge = { credential: "x".repeat(300_000), g_csrf_token: "a" };
    const auth = await post("/v1/auth/google", huge);
    assert.equal(auth.status, 413);
    assert.equal((await auth.json()).code, "PAYLOAD_TOO_LARGE");

    const bigCheckout = { ...checkoutBody, customerName: "y".repeat(200_000) };
    const checkout = await post("/v1/checkouts", bigCheckout, { "idempotency-key": "cap-1" });
    assert.equal(checkout.status, 413);

    const provider = handleRequest.constructor; // marker to keep tree-shaking honest
    void provider;
  });
});

test("checkout failures map to honest client codes", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    const context = buildContext();
    setAppContext(context);

    // Local validation and a definitive upstream refusal share HTTP 400 with distinct codes.
    stubProvider.created = 0;
    stubProvider.mode = "reject";
    const invalid = await post("/v1/checkouts", { ...checkoutBody, customerEmail: "bad" }, { "idempotency-key": "map-invalid" });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "INVALID_REQUEST");
    assert.equal(stubProvider.created, 0);
    const rejected = await post("/v1/checkouts", checkoutBody, { "idempotency-key": "map-1", "x-request-id": "support-refusal-fixture" });
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { ok: false, code: "PAYMENT_CREATE_REFUSED" });
    assert.equal(rejected.headers.get("x-request-id"), "support-refusal-fixture");
    assert.equal(stubProvider.created, 1);

    // Ambiguous provider outcome -> retryable 503 PROVIDER_UNAVAILABLE.
    stubProvider.mode = "timeout";
    const timedOut = await post("/v1/checkouts", checkoutBody, { "idempotency-key": "map-2" });
    assert.equal(timedOut.status, 503);
    assert.equal((await timedOut.json()).code, "PROVIDER_UNAVAILABLE");

    // Stock-out -> 409 INSUFFICIENT_INVENTORY (not IDEMPOTENCY_KEY_REUSED).
    stubProvider.mode = "ok";
    for (const lot of context.inventoryRef.lots.values()) lot.quantityOnHand = 0;
    const soldOut = await post("/v1/checkouts", checkoutBody, { "idempotency-key": "map-3" });
    assert.equal(soldOut.status, 409);
    assert.equal((await soldOut.json()).code, "INSUFFICIENT_INVENTORY");
  });
});

test("checkout rejects a pin proved for a different city before calling the provider", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    const context = buildContext();
    setAppContext(context);
    stubProvider.created = 0;
    const browser = "a".repeat(43);
    const point = { latitude: -6.81, longitude: 107.61 };
    const validationToken = issueCustomerPinToken({ ...point, address: { city: "Kota Bandung" } }, browser, context);
    const body = { ...checkoutBody, delivery: {
      phone: "+6281234567890", address: "Jl. Fixture No. 1", city: "Kabupaten Bogor",
      pin: { ...point, source: "map", confirmed: true, validationToken },
    } };
    const rejected = await post("/v1/checkouts", body, { cookie: "yubie_browser=" + browser, "idempotency-key": "pin-city-mismatch" });
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { ok: false, code: "DELIVERY_PIN_INVALID" });
    assert.equal(stubProvider.created, 0);
  });
});

test("checkout quote and submit only grant city coverage for the verified street", async () => {
  await withEnv({ YUBIE_ENV: "production", YUBIE_CHECKOUT_ADMISSION: "enabled", API_PROXY_TOKEN: "proxy-fixture" }, async () => {
    const context = buildContext();
    const tx = context.tx;
    const shipping = { authorize: async () => ({ policy: "free_promotional", amount: 0 }) };
    context.tx = { run: (operation, run) => tx.run(operation, repos => run({ ...repos, shipping })) };
    setAppContext(context);
    stubProvider.created = 0;
    stubProvider.mode = "ok";
    const browser = "b".repeat(43);
    const point = { latitude: -6.81, longitude: 107.61 };
    const address = { city: "Kota Bandung", postalCode: "40115" };
    const label = "Jl. Fixture No. 1";
    const validationToken = issueCustomerPinToken({ ...point, address, label, streetLevel: true }, browser, context);
    const pin = { ...point, source: "map", confirmed: true, validationToken };
    const delivery = { ...address, address: label, phone: "080000000000" };
    const headers = { "x-api-proxy-token": "proxy-fixture", cookie: "yubie_browser=" + browser, "idempotency-key": "city-coverage-fixture" };
    for (const invalid of [delivery, { ...delivery, address: "Jl. Fixture No. 2", pin }]) {
      const input = { ...checkoutBody, delivery: invalid };
      const quote = await post("/v1/checkouts/quote", input, headers);
      assert.equal(quote.status, 200);
      assert.equal((await quote.json()).data.shippingAvailable, false);
      const checkout = await post("/v1/checkouts", input, headers);
      assert.equal(checkout.status, 503);
      assert.equal((await checkout.json()).code, "SHIPPING_UNAVAILABLE");
    }
    assert.equal(stubProvider.created, 0);
    const input = { ...checkoutBody, delivery: { ...delivery, pin } };
    const quote = await post("/v1/checkouts/quote", input, headers);
    assert.equal(quote.status, 200);
    assert.equal((await quote.json()).data.shippingAvailable, true);
    const checkout = await post("/v1/checkouts", input, headers);
    assert.equal(checkout.status, 201);
    assert.equal(stubProvider.created, 1);
    const { data } = await checkout.json();
    const order = await context.orders.findByCheckoutRef(data.checkoutRef);
    assert.deepEqual(order.value.delivery, delivery);
  });
});

test("an expired delivery proof recovers the existing checkout but cannot create a new one", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    const context = buildContext();
    let now = Date.parse(context.clock.now());
    context.clock = { now: () => new Date(now).toISOString() };
    setAppContext(context);
    stubProvider.created = 0;
    stubProvider.mode = "ok";
    const browser = "b".repeat(43);
    const point = { latitude: -6.81, longitude: 107.61 };
    const address = { city: "Kota Bandung", postalCode: "40115" };
    const validationToken = issueCustomerPinToken({ ...point, address }, browser, context);
    const body = { ...checkoutBody, delivery: { ...address, phone: "080000000000", address: "Jl. Fixture No. 1",
      pin: { ...point, source: "map", confirmed: true, validationToken } } };
    const headers = { cookie: "yubie_browser=" + browser + "; yubie_checkout=" + "g".repeat(43), "idempotency-key": "pin-replay" };
    const first = await post("/v1/checkouts", body, headers);
    assert.equal(first.status, 201);
    now += 300_001;
    const replay = await post("/v1/checkouts", body, headers);
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), await first.json());
    const fresh = await post("/v1/checkouts", body, { ...headers, "idempotency-key": "pin-new" });
    assert.equal(fresh.status, 400);
    assert.deepEqual(await fresh.json(), { ok: false, code: "DELIVERY_PIN_INVALID" });
    assert.equal(stubProvider.created, 1);
  });
});

test("out-of-order terminal webhook acknowledged as stale, state unchanged", async () => {
  await withEnv({ YUBIE_ENV: "development" }, async () => {
    const context = buildContext();
    setAppContext(context);
    stubProvider.mode = "ok";

    const created = await post("/v1/checkouts", checkoutBody, { "idempotency-key": "stale-1" });
    assert.equal(created.status, 201);
    const checkout = (await created.json()).data;

    const completed = await post("/v1/webhooks/xendit/payment-session", {
      event: "payment_session.completed",
      business_id: "biz-1",
      data: { payment_session_id: `ps_${checkout.checkoutRef}`, reference_id: checkout.checkoutRef, status: "COMPLETED", currency: "IDR", amount: checkout.totalAmount },
    }, { "x-callback-token": "webhook-secret" });
    assert.equal(completed.status, 200);

    const lateExpired = await post("/v1/webhooks/xendit/payment-session", {
      event: "payment_session.expired",
      business_id: "biz-1",
      data: { payment_session_id: `ps_${checkout.checkoutRef}`, reference_id: checkout.checkoutRef, status: "EXPIRED" },
    }, { "x-callback-token": "webhook-secret" });
    assert.equal(lateExpired.status, 202);
    assert.equal((await lateExpired.json()).data.result, "stale");

    const status = await (await get(`/v1/checkouts/${checkout.checkoutToken}`)).json();
    assert.equal(status.data.orderStatus, "paid", "succeeded payment never regresses");
    assert.equal(status.data.paymentStatus, "succeeded");
  });
});
