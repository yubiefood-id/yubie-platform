import test from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import {readFileSync,readdirSync} from 'node:fs';
import * as persistence from '@yubie/persistence';
import { runShipmentDispatch } from '../dist/shipment-dispatch-handler.js';

const ENV_NAMES = ["SHIPPING_EXECUTION_MODE","SHIPPING_PROVIDER","BITESHIP_API_KEY","BITESHIP_ENV","BITESHIP_WEBHOOK_SECRET","BITESHIP_WEBHOOK_SECRET_HEADER","SHIPPING_PILOT_MAX_BOOKINGS","SHIPPING_PILOT_BUDGET_IDR","SHIPPING_FREE_SUBSIDY_MAX_IDR","YUBIE_ENV","COMMERCE_PROVIDER","YUBIE_LAUNCH_PROFILE","DATABASE_URL","API_PROXY_TOKEN","APP_ORIGIN"];

function countingFetch(calls) {
  return async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.endsWith("/v1/orders") && init?.method === "POST") {
      calls.posts.push(body);
      return { ok: true, status: 200, json: async () => ({ success: true, object: "order", id: `bs_${calls.posts.length}`, reference_id: body?.reference_id, price: 20000, currency: "IDR", status: "confirmed", courier: { tracking_id: "T1", waybill_id: `WYB-${calls.posts.length}`, company: "JNE", type: "reg" } }) };
    }
    if (url.includes("/v1/orders/")) return { ok: true, status: 200, json: async () => ({ success: true, id: "bs_x", status: "confirmed", price: 20000, currency: "IDR", courier: { waybill_id: "WYB-X", company: "JNE", type: "reg" } }) };
    return { ok: true, status: 200, json: async () => ({ success: true, pricing: [] }) };
  };
}

async function ephemeral() {
  const admin = postgres(process.env.DATABASE_URL, { max: 1 });
  const name = "q73_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  await admin`CREATE DATABASE ${admin(name)}`;
  const url = new URL(process.env.DATABASE_URL); url.pathname = "/" + name;
  const db = persistence.createDatabase(url.toString());
  for (const f of readdirSync(new URL('../../../packages/persistence/migrations/', import.meta.url)).filter(x => x.endsWith('.sql')).sort()) {
    await db.client.unsafe(readFileSync(new URL('../../../packages/persistence/migrations/' + f, import.meta.url), 'utf8'));
  }
  return { db, cleanup: async () => { await persistence.closeDatabase(db); await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; await admin.end(); } };
}

const NOW = () => new Date().toISOString();

/** Bare order + committed shipment + committed pilot ledger row (pre-existing usage). */
async function seedCommittedBooking(db, orderId, shipmentId, { quoted = 20000, actual = null } = {}) {
  await db.client`INSERT INTO orders (id,checkout_ref,checkout_public_token,status,customer_email,total_amount,subtotal_amount,shipping_amount,discount_amount,grand_total_amount,created_at,updated_at)
    VALUES (${orderId},${"ref_" + orderId},${"tok_" + orderId},'completed','ops@example.invalid',20000,0,20000,0,20000,now(),now())`;
  await db.client`INSERT INTO shipments (id,order_id,package_index,dispatch_generation,reference_id,provider_order_id,status,quoted_amount_idr,actual_amount_idr,version,created_at,updated_at)
    VALUES (${shipmentId},${orderId},0,1,${"ybshp-" + shipmentId},${"bs_" + shipmentId},'booked',${quoted},${actual},1,now(),now())`;
  await db.client`INSERT INTO shipment_pilot_ledger (id,shipment_id,reference_id,state,amount_idr,created_at,updated_at)
    VALUES (${"led_" + shipmentId},${shipmentId},${"ybshp-" + shipmentId},'committed',${actual ?? quoted},now(),now())`;
}

async function seedBase(db) {
  await db.client`INSERT INTO shipping_origins (id,label,contact_name,contact_phone,address,postal_code,is_active,version,created_at,updated_at)
    VALUES ('origin_1','Gudang Utama','Owner','+6281200000001','Jl. Gudang Utama 1','45363',true,1,now(),now())`;
  await db.client`INSERT INTO sku_shipping_profiles (id,sku,weight_grams,length_cm,width_cm,height_cm,storage_class,effective_from,version,created_at)
    VALUES ('prof_flour','YBF-250',260,10,6,4,'shelf_stable',now(),1,now())`;

  await db.client`INSERT INTO ops_staff_grants (subject,role,granted_by,approval_ref,granted_at) VALUES ('packer','fulfillment','TEST_ONLY_BOOTSTRAP','TEST_ONLY_APPROVAL',now())`;
}

const LINES = [{ id: "flour-250g", productId: "flour", productName: "Tepung Yubie", sizeId: "250g", sizeLabel: "250 g", quantity: 2, unitPrice: 35000 }];

async function seedOrder(db, orderId, { shipping = { policy: "courier", amount: 20000, quoteId: null }, lines = LINES, quotePrice = 20000, paymentStatus = "succeeded" } = {}) {
  const now = NOW();
  const quoteId = shipping.quoteId ?? `sq_${orderId}`;
  await db.client`INSERT INTO shipping_quotes (id,principal_key,cart_hash,destination_hash,origin_id,parcels_digest,courier_company,courier_service_code,courier_service_name,delivery_type,offered_amount_idr,provider_amount_idr,subsidy_amount_idr,tax_amount_idr,tax_policy_version,status,valid_until,created_at)
    VALUES (${quoteId},'guest:' || repeat('a',64),repeat('c',64),repeat('d',64),'origin_1',repeat('p',64),'JNE','jne_reg','Reguler','scheduled',${shipping.policy === "free_promotional" ? 0 : quotePrice},${quotePrice},${shipping.policy === "free_promotional" ? quotePrice : 0},0,${shipping.policy === "free_promotional" ? "free-subsidy-v1" : "non-pkp-v1"},'quoted',now()+interval '1 hour',now())`;
  const shippingAmount = shipping.amount;
  await db.client`INSERT INTO orders (id,checkout_ref,checkout_public_token,status,customer_name,customer_phone,delivery_jsonb,shipping_jsonb,lines_jsonb,currency,subtotal_amount,shipping_amount,discount_amount,grand_total_amount,total_amount,created_at,updated_at)
    VALUES (${orderId},${"ref_" + orderId},${"tok_" + orderId},'paid','Pelanggan','+6281300000002',
    ${JSON.stringify({ name: "Pelanggan", phone: "+6281300000002", address: "Jl. Rumah 2", city: "Bandung", postalCode: "40115" })}::jsonb,
    ${JSON.stringify({ ...shipping, quoteId, providerAmountIdr: quotePrice, subsidyAmountIdr: shipping.policy === "free_promotional" ? quotePrice : 0, taxAmountIdr: 0, taxPolicyVersion: shipping.policy === "free_promotional" ? "free-subsidy-v1" : "non-pkp-v1" })}::jsonb,
    ${JSON.stringify(lines)}::jsonb,'IDR',${lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0)},${shippingAmount},0,${lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0) + shippingAmount},${lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0) + shippingAmount},${now},${now})`;
  await db.client`INSERT INTO order_payments (id,order_id,provider,provider_session_id,provider_payment_id,currency,status,amount,created_at,updated_at)
    VALUES (${"pay_" + orderId},${orderId},'ipaymu',${"sess_" + orderId},'9001','IDR',${paymentStatus},${lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0) + shippingAmount},now(),now())`;
  // Real TX1 consumes the quote; mirror that state so dispatch guards pass.
  await db.client`UPDATE shipping_quotes SET status='consumed', consumed_at=now(), order_id=${orderId} WHERE id=${quoteId}`;
}

async function pack(db, orderId) {
  const ops = new persistence.PostgresOperations(db, { writesEnabled: true, checkoutAdmission: "enabled", environment: "test" });
  await ops.fulfill("packer", `k1_${orderId}`, orderId, { expectedVersion: 0, stage: "packing", reason: "TEST_ONLY packing" });
  await ops.fulfill("packer", `k2_${orderId}`, orderId, { expectedVersion: 1, stage: "packed", reason: "TEST_ONLY packed" });
  return ops;
}

function setEnv(overrides = {}) {
  const saved = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
  const base = {
    YUBIE_ENV: "test", COMMERCE_PROVIDER: "preview", YUBIE_LAUNCH_PROFILE: "DIRECT_COMMERCE_SANDBOX",
    SHIPPING_EXECUTION_MODE: "sandbox", SHIPPING_PROVIDER: "biteship", BITESHIP_API_KEY: "test_key_only", BITESHIP_ENV: "sandbox",
  };
  for (const name of ENV_NAMES) delete process.env[name];
  Object.assign(process.env, base, overrides);
  return () => { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } };
}

test("P0-A pilot count is a hard maximum: 4 of 5 used with 5 ready -> exactly one booking", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv({ SHIPPING_EXECUTION_MODE: "pilot", SHIPPING_PILOT_MAX_BOOKINGS: "5", SHIPPING_PILOT_BUDGET_IDR: "1000000" });
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    // 4 committed bookings already consume the pilot count.
    for (let i = 1; i <= 4; i += 1) {
      await seedCommittedBooking(db, "o_c" + i, "shp_c" + i);
    }
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    // 5 fresh ready shipments compete for the single remaining slot.
    for (let i = 1; i <= 5; i += 1) {
      const orderId = `ord_a_${i}`;
      await seedOrder(db, orderId);
      await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId, checkoutRef: "ref_" + orderId, shipping: { policy: "courier", amount: 20000, quoteId: `sq_${orderId}` }, currency: "IDR" }, NOW());
      await pack(db, orderId);
    }
    await runShipmentDispatch(db, "t");
    assert.equal(calls.posts.length, 1, "exactly one additional booking admitted");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipments WHERE provider_order_id IS NOT NULL`)[0].n, 5);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_intents WHERE state='pending'`)[0].n, 4, "others remain pending, not failed");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-A budget admission counts each new booking's estimated cost", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv({ SHIPPING_EXECUTION_MODE: "pilot", SHIPPING_PILOT_MAX_BOOKINGS: "10", SHIPPING_PILOT_BUDGET_IDR: "50000" });
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    // Committed cost 40000; next booking quoted 20000 would exceed 50000.
    await seedCommittedBooking(db, "o_b1", "shp_b1", { quoted: 40000, actual: 40000 });
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    await seedOrder(db, "ord_budget");
    await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId: "ord_budget", checkoutRef: "ref_ord_budget", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_budget" }, currency: "IDR" }, NOW());
    await pack(db, "ord_budget");
    await runShipmentDispatch(db, "t");
    assert.equal(calls.posts.length, 0, "no provider request when remaining budget < estimated cost");
    assert.equal((await db.client`SELECT status FROM shipments WHERE order_id='ord_budget'`)[0].status, "ready", "shipment untouched, retried later");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-A concurrent workers never exceed the hard maximum", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv({ SHIPPING_EXECUTION_MODE: "pilot", SHIPPING_PILOT_MAX_BOOKINGS: "3", SHIPPING_PILOT_BUDGET_IDR: "1000000" });
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    for (let i = 1; i <= 6; i += 1) {
      const orderId = `ord_c_${i}`;
      await seedOrder(db, orderId);
      await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId, checkoutRef: "ref_" + orderId, shipping: { policy: "courier", amount: 20000, quoteId: `sq_${orderId}` }, currency: "IDR" }, NOW());
      await pack(db, orderId);
    }
    // Two dispatch runs racing through the same pool.
    await Promise.all([runShipmentDispatch(db, "w1"), runShipmentDispatch(db, "w2")]);
    const booked = (await db.client`SELECT COUNT(*)::int AS n FROM shipments WHERE provider_order_id IS NOT NULL`)[0].n;
    assert.ok(booked <= 3, `committed bookings ${booked} must never exceed 3`);
    assert.equal(calls.posts.length, booked, "every provider POST produced exactly one committed booking");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-A ambiguous outcome holds quota until reconciled", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv({ SHIPPING_EXECUTION_MODE: "pilot", SHIPPING_PILOT_MAX_BOOKINGS: "1", SHIPPING_PILOT_BUDGET_IDR: "1000000" });
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    let timedOut = false;
    globalThis.fetch = async (url, init) => {
      if (url.endsWith("/v1/orders") && init?.method === "POST") {
        if (!timedOut) { timedOut = true; const error = new Error("aborted"); error.name = "TimeoutError"; throw error; }
        return { ok: true, status: 200, json: async () => ({ success: true, id: "bs_second", price: 20000, currency: "IDR", status: "confirmed", courier: { waybill_id: "WYB-S", company: "JNE" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await seedOrder(db, "ord_u1");
    await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId: "ord_u1", checkoutRef: "ref_ord_u1", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_u1" }, currency: "IDR" }, NOW());
    await pack(db, "ord_u1");
    await runShipmentDispatch(db, "t1"); // -> booking_unknown (may exist at provider)
    assert.equal((await db.client`SELECT status FROM shipments`)[0].status, "booking_unknown");
    // A second ready order must NOT be admitted: the ambiguous first booking
    // still reserves the single pilot slot.
    await seedOrder(db, "ord_u2");
    await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId: "ord_u2", checkoutRef: "ref_ord_u2", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_u2" }, currency: "IDR" }, NOW());
    await pack(db, "ord_u2");
    await runShipmentDispatch(db, "t2");
    assert.equal((await db.client`SELECT status FROM shipments WHERE order_id='ord_u2'`)[0].status, "ready", "ambiguous booking keeps reserving the quota");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-A price adjustment raises committed cost and blocks further budget use (GREATEST)", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv({ SHIPPING_EXECUTION_MODE: "pilot", SHIPPING_PILOT_MAX_BOOKINGS: "10", SHIPPING_PILOT_BUDGET_IDR: "50000" });
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    // Quoted 20000 -> booked -> provider repriced to 45000 (actual > quoted).
    await seedCommittedBooking(db, "o_p1", "shp_p1", { quoted: 20000, actual: null });
    await repo.recordPriceChange({ providerOrderId: "bs_shp_p1", priceIdr: 45000, shippingFeeIdr: null, occurredAt: NOW() }, NOW());
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    await seedOrder(db, "ord_p2");
    await repo.ensureForPaidOrder({ orderId: "ord_p2", checkoutRef: "ref_ord_p2", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_p2" }, currency: "IDR" }, NOW());
    await pack(db, "ord_p2");
    await runShipmentDispatch(db, "t");
    assert.equal(calls.posts.length, 0, "repriced cost consumes the budget despite the lower original quote");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-B a missing SKU profile blocks dispatch instead of partially booking", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    // Two-SKU order: shake has NO profile (seedBase only registers flour).
    const twoLines = [...LINES, { id: "shake-1", productId: "shake", productName: "Shake Yubie", sizeId: "sachet", sizeLabel: "1 sachet", quantity: 1, unitPrice: 19500 }];
    await seedOrder(db, "ord_partial", { lines: twoLines });
    await new persistence.PostgresShipmentRepository(db).ensureForPaidOrder({ orderId: "ord_partial", checkoutRef: "ref_ord_partial", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_partial" }, currency: "IDR" }, NOW());
    await pack(db, "ord_partial");
    let posts = 0;
    globalThis.fetch = async (url, init) => { if (url.endsWith("/v1/orders") && init?.method === "POST") { posts += 1; } return { ok: true, status: 200, json: async () => ({ success: true }) }; };
    await runShipmentDispatch(db, "t");
    assert.equal(posts, 0, "Biteship must never receive a partial item list");
    const shipment = (await db.client`SELECT status, blocked_reason FROM shipments WHERE order_id='ord_partial'`)[0];
    assert.equal(shipment.status, "held");
    assert.equal(shipment.blocked_reason, "SKU_PROFILE_MISSING");
    assert.ok((await db.client`SELECT COUNT(*)::int AS n FROM audit_events WHERE action='shipment.dispatch_blocked'`)[0].n >= 1, "machine-readable audit event recorded");
    // Operator adds the missing profile (sku is UNIQUE — one effective row per
    // SKU) and requeues -> booking succeeds with ALL items.
    await db.client`INSERT INTO sku_shipping_profiles (id,sku,weight_grams,storage_class,effective_from,version,created_at) VALUES ('prof_shake2','YBS-045',45,'shelf_stable',now(),2,now())`;
    const ops = new persistence.PostgresOperations(db, { writesEnabled: true, checkoutAdmission: "enabled", environment: "test" });
    await ops.requeueShipment("packer", "rq1", "ord_partial", "TEST_ONLY profile fixed");
    const bodies = [];
    globalThis.fetch = async (url, init) => {
      if (url.endsWith("/v1/orders") && init?.method === "POST") { posts += 1; bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ success: true, id: "bs_fixed", price: 20000, currency: "IDR", status: "confirmed", courier: { waybill_id: "WYB-F", company: "JNE" } }) }; }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await runShipmentDispatch(db, "t2");
    assert.equal(bodies.length, 1, "requeued dispatch books exactly once");
    assert.equal(bodies[0].items.length, 2, "complete item list after fix");
    assert.deepEqual(bodies[0].items.map((item) => item.sku).sort(), ["YBF-250", "YBS-045"]);
    assert.equal(bodies[0].items.find((item) => item.sku === "YBF-250").quantity, 2);
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-B valid mixed-SKU order books the exact purchased goods; recall blocks dispatch", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    await db.client`INSERT INTO sku_shipping_profiles (id,sku,weight_grams,length_cm,width_cm,height_cm,storage_class,effective_from,version,created_at)
      VALUES ('prof_shake','YBS-045',45,8,5,2,'shelf_stable',now(),1,now())`;
    const repo = new persistence.PostgresShipmentRepository(db);
    // Exact representation: quantities and values come from the order lines.
    const twoLines = [...LINES, { id: "shake-1", productId: "shake", productName: "Shake Yubie", sizeId: "sachet", sizeLabel: "1 sachet", quantity: 3, unitPrice: 19500 }];
    await seedOrder(db, "ord_mixed", { lines: twoLines });
    await repo.ensureForPaidOrder({ orderId: "ord_mixed", checkoutRef: "ref_ord_mixed", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_mixed" }, currency: "IDR" }, NOW());
    await pack(db, "ord_mixed");
    const bodies = [];
    globalThis.fetch = async (url, init) => {
      if (url.endsWith("/v1/orders") && init?.method === "POST") { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ success: true, id: "bs_m", price: 20000, currency: "IDR", status: "confirmed", courier: { waybill_id: "WYB-M", company: "JNE" } }) }; }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await runShipmentDispatch(db, "t");
    assert.equal(bodies.length, 1);
    const shakeItem = bodies[0].items.find((item) => item.sku === "YBS-045");
    assert.equal(shakeItem.quantity, 3, "purchased quantity exact");
    assert.equal(shakeItem.value, 19500, "declared value is the real unit price");
    assert.equal(bodies[0].items.find((item) => item.sku === "YBF-250").weight, 260, "approved profile weight");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-B recalled lot blocks an already-packed shipment", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedOrder(db, "ord_recall");
    await repo.ensureForPaidOrder({ orderId: "ord_recall", checkoutRef: "ref_ord_recall", shipping: { policy: "courier", amount: 20000, quoteId: "sq_ord_recall" }, currency: "IDR" }, NOW());
    await pack(db, "ord_recall");
    // Recall lands between packing and dispatch.
    await db.client`INSERT INTO inventory_lots (id,product_id,size_id,lot_code,quantity_on_hand,expiry_date,status,created_at,updated_at) VALUES ('lot_1','flour','250g','LOT-R1',0,'2030-01-01','recalled',now(),now()) ON CONFLICT DO NOTHING`;
    await db.client`INSERT INTO inventory_reservations (id,order_id,lot_id,product_id,size_id,quantity,status,expires_at,created_at,updated_at) VALUES ('res_1','ord_recall','lot_1','flour','250g',2,'consumed',now()+interval '1 day',now(),now()) ON CONFLICT DO NOTHING`;
    let posts = 0;
    globalThis.fetch = async (url, init) => { if (url.endsWith("/v1/orders") && init?.method === "POST") posts += 1; return { ok: true, status: 200, json: async () => ({ success: true }) }; };
    await runShipmentDispatch(db, "t");
    assert.equal(posts, 0, "recalled stock can never be dispatched");
    const shipment = (await db.client`SELECT status, blocked_reason FROM shipments WHERE order_id='ord_recall'`)[0];
    assert.equal(shipment.status, "held");
    assert.equal(shipment.blocked_reason, "INVENTORY_BLOCKED");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-C subsidized free order: customer pays Rp0, merchant books and records the real courier cost", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    // Subsidized free_promotional shipping snapshot (as TX1 writes it).
    await seedOrder(db, "ord_free", { shipping: { policy: "free_promotional", amount: 0, quoteId: "sq_free" }, quotePrice: 18000 });
    const order = (await db.client`SELECT grand_total_amount, shipping_jsonb FROM orders WHERE id='ord_free'`)[0];
    assert.equal(order.grand_total_amount, 70000, "customer total excludes shipping (iPaymu integrity)");
    assert.equal(order.shipping_jsonb.subsidyAmountIdr, 18000);
    // Payment success -> shipment despite the Rp0 policy.
    assert.equal(await repo.ensureForPaidOrder({ orderId: "ord_free", checkoutRef: "ref_ord_free", shipping: { policy: "free_promotional", amount: 0, quoteId: "sq_free", providerAmountIdr: 18000, subsidyAmountIdr: 18000 }, currency: "IDR" }, NOW()), "created");
    await pack(db, "ord_free");
    const bodies = [];
    globalThis.fetch = async (url, init) => {
      if (url.endsWith("/v1/orders") && init?.method === "POST") { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ success: true, id: "bs_free", price: 18000, currency: "IDR", status: "confirmed", courier: { waybill_id: "WYB-FR", company: "JNE", type: "reg" } }) }; }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    await runShipmentDispatch(db, "t");
    assert.equal(bodies.length, 1, "free order dispatches automatically after packing");
    const kinds = (await db.client`SELECT kind, amount_idr FROM shipment_finance_events WHERE order_id='ord_free' ORDER BY created_at`);
    const byKind = Object.fromEntries(kinds.map((row) => [row.kind, row.amount_idr]));
    assert.equal(byKind.customer_charged, 0, "customer shipping charge Rp0");
    assert.equal(byKind.merchant_subsidy, 18000, "merchant subsidy recorded");
    assert.equal(byKind.provider_booked, 18000, "actual courier expense recorded");
    assert.equal((await db.client`SELECT actual_amount_idr FROM shipments WHERE order_id='ord_free'`)[0].actual_amount_idr, 18000);
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("P0-C historic plain-free order stays manual (no backfill)", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    assert.equal(await repo.ensureForPaidOrder({ orderId: "ord_hist", checkoutRef: "ref_ord_hist", shipping: { policy: "free_promotional", amount: 0 }, currency: "IDR" }, NOW()), "skipped");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipments`)[0].n, 0);
  } finally { restore(); await cleanup(); }
});

// ---------------------------------------------------------------------------
// COM-03 dispatch safety. Real PostgreSQL, synthetic orders, the repository
// boundary and the real dispatch handler. The provider is always a fake
// transport: no real booking, no provider call, no customer data.
// ---------------------------------------------------------------------------

async function seedReadyDispatch(db, repo, orderId) {
  await seedOrder(db, orderId);
  await repo.ensureForPaidOrder({ orderId, checkoutRef: "ref_" + orderId, shipping: { policy: "courier", amount: 20000, quoteId: "sq_" + orderId }, currency: "IDR" }, NOW());
  await pack(db, orderId);
}

/** A provider acceptance as the dispatch handler reports it for one lease attempt. */
function syntheticBooking(lease, providerOrderId, overrides = {}) {
  return { ...lease, providerOrderId, priceIdr: 20000, waybillId: null, trackingId: null, trackingUrl: null,
    courierCompany: "JNE", courierType: "reg", rawStatus: "confirmed", ...overrides };
}

/** A recalled lot reserved for the order, as a recall landing after packing looks. */
async function recallReservedLot(db, suffix, orderId) {
  await db.client`INSERT INTO inventory_lots (id,product_id,size_id,lot_code,quantity_on_hand,expiry_date,status,created_at,updated_at)
    VALUES (${"lot_" + suffix},'flour','250g',${"LOT-" + suffix},0,'2030-01-01','recalled',now(),now())`;
  await db.client`INSERT INTO inventory_reservations (id,order_id,lot_id,product_id,size_id,quantity,status,expires_at,created_at,updated_at)
    VALUES (${"res_" + suffix},${orderId},${"lot_" + suffix},'flour','250g',2,'consumed',now()+interval '1 day',now(),now())`;
}

test("P0-A quota snapshot counts a reservation that commits during admission", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    for (const orderId of ["ord_snap_a", "ord_snap_b"]) {
      await seedOrder(db, orderId);
      await repo.ensureForPaidOrder({ orderId, checkoutRef: "ref_" + orderId, shipping: { policy: "courier", amount: 20000, quoteId: `sq_${orderId}` }, currency: "IDR" }, NOW());
      await pack(db, orderId);
    }
    const bounds = { maxBookings: 1, budgetIdr: 20000 };
    const first = await repo.claimDispatchIntents(1, NOW(), 60000, bounds);
    assert.equal(first.length, 1);
    assert.equal((await repo.markDispatchSent(first[0], NOW())).sent, true);
    let transitioned = false;
    let acceptance;
    // Acceptance starts right after the usage query returns. It must wait for
    // the admission lock, so admission commits before the booking does.
    const wrapped = { ...db, client: { begin: fn => db.client.begin(tx => fn(async (strings, ...values) => {
      const rows = await tx(strings, ...values);
      const statement = strings.join("?");
      if (!transitioned && statement.includes("FROM shipments") && statement.includes("COUNT(*)") && statement.includes("provider_order_id IS NOT NULL")) {
        transitioned = true;
        acceptance = repo.recordBookingAccepted(syntheticBooking(first[0], "bs_snapshot"), NOW());
      }
      return rows;
    })) } };
    const second = await new persistence.PostgresShipmentRepository(wrapped).claimDispatchIntents(1, NOW(), 60000, bounds);
    await acceptance;
    assert.equal(transitioned, true, "test must exercise the transition at the usage query");
    assert.equal(second.length, 0, "committed and reserved usage cannot disappear between snapshots");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipments WHERE provider_order_id IS NOT NULL`)[0].n, 1);
  } finally { await cleanup(); }
});

test("pilot admission reserves provider cost for subsidized shipments, not customer charge", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    for (const orderId of ["pilot_free_a", "pilot_free_b"]) {
      const shipping = { policy: "free_promotional", amount: 0, quoteId: "sq_" + orderId, providerAmountIdr: 18000, subsidyAmountIdr: 18000 };
      await seedOrder(db, orderId, { shipping, quotePrice: 18000 });
      await repo.ensureForPaidOrder({ orderId, checkoutRef: "ref_" + orderId, shipping, currency: "IDR" }, NOW());
      await pack(db, orderId);
    }
    const tooSmall = await repo.claimDispatchIntents(5, NOW(), 60000, { maxBookings: 5, budgetIdr: 17000 });
    assert.equal(tooSmall.length, 0, "provider quote exceeds budget despite Rp0 customer shipping");
    const admitted = await repo.claimDispatchIntents(5, NOW(), 60000, { maxBookings: 5, budgetIdr: 30000 });
    assert.equal(admitted.length, 1, "two Rp18000 provider quotes cannot fit Rp30000");
    const remaining = await repo.claimDispatchIntents(5, NOW(), 60000, { maxBookings: 5, budgetIdr: 30000 });
    assert.equal(remaining.length, 0, "already reserved provider cost must count in subsequent claims");
    const charges = await db.client`SELECT shipping_amount FROM orders ORDER BY id`;
    assert.deepEqual(charges.map(row => Number(row.shipping_amount)), [0, 0], "customer price remains unchanged");
  } finally { await cleanup(); }
});

test("pilot reclaim preserves the existing expired lease reservation at its cap", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    for (const orderId of ["pilot_lease_a", "pilot_lease_b"]) {
      await seedReadyDispatch(db, repo, orderId);
    }
    const now = Date.now();
    const bounds = { maxBookings: 1, budgetIdr: 20000 };
    const first = await repo.claimDispatchIntents(5, new Date(now).toISOString(), 1000, bounds);
    assert.equal(first.length, 1);
    const competing = await Promise.all([
      repo.claimDispatchIntents(5, new Date(now + 2000).toISOString(), 60000, bounds),
      repo.claimDispatchIntents(5, new Date(now + 2000).toISOString(), 60000, bounds),
    ]);
    const reclaimed = competing.flat();
    assert.equal(reclaimed.length, 1, "an expired unmarked lease may recover its existing reservation, not acquire another");
    assert.equal(reclaimed[0].intentId, first[0].intentId);
    assert.equal(reclaimed[0].referenceId, first[0].referenceId);
    assert.equal(reclaimed[0].attempts, first[0].attempts + 1);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipments WHERE status='booking_pending'`)[0].n, 1);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_intents WHERE state='pending'`)[0].n, 1);
  } finally { await cleanup(); }
});

test("pilot usage combines paid and subsidized provider quotes, not mutable order JSON or lower actual cost", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "pilot_mixed_paid");
    const [lease] = await repo.claimDispatchIntents(1, NOW(), 60000, { maxBookings: 3, budgetIdr: 20000 });
    assert.ok(lease);
    assert.equal((await repo.markDispatchSent(lease, NOW())).sent, true);
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_pilot_mixed_paid", { priceIdr: 1000 }), NOW()), "applied");
    const free = { policy: "free_promotional", amount: 0, quoteId: "sq_pilot_mixed_free", providerAmountIdr: 1000, subsidyAmountIdr: 1000 };
    await seedOrder(db, "pilot_mixed_free", { shipping: free, quotePrice: 18000 });
    await repo.ensureForPaidOrder({ orderId: "pilot_mixed_free", checkoutRef: "ref_pilot_mixed_free", shipping: free, currency: "IDR" }, NOW());
    await pack(db, "pilot_mixed_free");
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000, { maxBookings: 3, budgetIdr: 37000 })).length, 0);
    const admitted = await repo.claimDispatchIntents(1, NOW(), 60000, { maxBookings: 3, budgetIdr: 38000 });
    assert.equal(admitted.length, 1);
    assert.equal(admitted[0].orderId, "pilot_mixed_free");
  } finally { await cleanup(); }
});

test("pilot admission fails closed for missing, unconsumed and wrong-order quotes", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    for (const orderId of ["pilot_q_missing", "pilot_q_unconsumed", "pilot_q_wrong"]) {
      await seedReadyDispatch(db, repo, orderId);
    }
    await db.client`UPDATE shipments SET quote_id=NULL WHERE order_id='pilot_q_missing'`;
    await db.client`UPDATE shipping_quotes SET status='quoted',consumed_at=NULL,order_id=NULL WHERE id='sq_pilot_q_unconsumed'`;
    await db.client`UPDATE shipments SET quote_id='sq_pilot_q_missing' WHERE order_id='pilot_q_wrong'`;
    const leases = await repo.claimDispatchIntents(5, NOW(), 60000, { maxBookings: 5, budgetIdr: 1000000 });
    assert.equal(leases.length, 0);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_intents WHERE state='pending'`)[0].n, 3);
  } finally { await cleanup(); }
});

test("pilot usage retains legacy commitments and pauses new admission when historical cost is unknown", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedCommittedBooking(db, "pilot_legacy", "shp_pilot_legacy", { quoted: 40000, actual: 1000 });
    await seedCommittedBooking(db, "pilot_unknown", "shp_pilot_unknown", { quoted: 0, actual: null });
    await seedReadyDispatch(db, repo, "pilot_legacy_next");
    const bounds = { maxBookings: 5, budgetIdr: 60000 };
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000, bounds)).length, 0);
    // Supply a synthetic known historical cost; the legacy Rp40000 quote still counts.
    await db.client`UPDATE shipments SET actual_amount_idr=1000 WHERE id='shp_pilot_unknown'`;
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000, bounds)).length, 0);
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000, { ...bounds, budgetIdr: 61000 })).length, 1);
  } finally { await cleanup(); }
});

// Hold a quota writer inside its transaction after the write. A competing
// admission must take the same lock before reading the updated usage.
async function quotaWriterRace(db, write, claim) {
  let locked = false;
  let signalWritten, releaseWriter, signalClaim;
  const written = new Promise(resolve => { signalWritten = resolve; });
  const release = new Promise(resolve => { releaseWriter = resolve; });
  const claimStarted = new Promise(resolve => { signalClaim = resolve; });
  const writerDb = { ...db, client: { begin: fn => db.client.begin(tx => fn(async (strings, ...values) => {
    const rows = await tx(strings, ...values);
    const statement = strings.join("?");
    if (statement.includes("pg_advisory_xact_lock") && statement.includes("shipment-pilot-quota")) locked = true;
    if (statement.includes("UPDATE shipments SET") && statement.includes("actual_amount_idr=")) {
      signalWritten();
      await release;
    }
    return rows;
  })) } };
  const claimDb = { ...db, client: { begin: fn => db.client.begin(tx => fn(async (strings, ...values) => {
    if (strings.join("?").includes("pg_advisory_xact_lock")) {
      const [backend] = await tx`SELECT pg_backend_pid() AS pid`;
      signalClaim(Number(backend.pid));
    }
    return tx(strings, ...values);
  })) } };
  const writer = write(new persistence.PostgresShipmentRepository(writerDb));
  let reader;
  try {
    await Promise.race([written, writer.then(() => { throw new Error("writer finished without transaction barrier"); })]);
    assert.equal(locked, true, "quota-increasing write must acquire the admission lock");
    reader = claim(new persistence.PostgresShipmentRepository(claimDb));
    const pid = await Promise.race([claimStarted, reader.then(() => { throw new Error("claim finished without admission lock"); })]);
    // Observe the actual blocked PostgreSQL backend, not merely the JS call.
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [observed] = await db.client`SELECT EXISTS (
        SELECT 1 FROM pg_locks WHERE pid=${pid} AND locktype='advisory' AND NOT granted
      ) AS waiting`;
      if (observed.waiting) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true, "reader must wait on the writer's actual PostgreSQL advisory lock");
    releaseWriter();
    await writer;
    return await reader;
  } finally {
    releaseWriter();
    await Promise.allSettled([writer, ...(reader ? [reader] : [])]);
  }
}

test("pilot admission serializes higher actual booking acceptance and price adjustments", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    for (const orderId of ["pilot_price_first", "pilot_price_next"]) {
      await seedReadyDispatch(db, repo, orderId);
    }
    const [lease] = await repo.claimDispatchIntents(1, NOW(), 60000, { maxBookings: 3, budgetIdr: 20000 });
    assert.ok(lease);
    assert.equal((await repo.markDispatchSent(lease, NOW())).sent, true);
    const bounds = { maxBookings: 3, budgetIdr: 50000 };
    const accepted = await quotaWriterRace(db, r => r.recordBookingAccepted(syntheticBooking(lease, "bs_pilot_price", { priceIdr: 40000 }), NOW()), r => r.claimDispatchIntents(1, NOW(), 60000, bounds));
    assert.equal(accepted.length, 0, "known Rp40000 actual leaves insufficient budget");
    const adjusted = await quotaWriterRace(db, r => r.recordPriceChange({ providerOrderId: "bs_pilot_price", priceIdr: 45000, shippingFeeIdr: null, occurredAt: NOW() }, NOW()), r => r.claimDispatchIntents(1, NOW(), 60000, { ...bounds, budgetIdr: 60000 }));
    assert.equal(adjusted.length, 0, "Rp40000 + Rp20000 would fit before repricing, Rp45000 + Rp20000 must not fit afterward");
    const row = (await db.client`SELECT actual_amount_idr FROM shipments WHERE id=${lease.shipmentId}`)[0];
    assert.equal(Number(row.actual_amount_idr), 45000);
    const events = await db.client`SELECT kind, amount_idr FROM shipment_finance_events WHERE shipment_id=${lease.shipmentId}`;
    assert.equal(Number(events.find(e => e.kind === "provider_booked").amount_idr), 40000);
    assert.equal(Number(events.find(e => e.kind === "price_adjustment").amount_idr), 45000);
    const order = (await db.client`SELECT shipping_amount, grand_total_amount FROM orders WHERE id=${lease.orderId}`)[0];
    assert.equal(Number(order.shipping_amount), 20000);
    assert.equal(Number(order.grand_total_amount), 90000);
  } finally { await cleanup(); }
});

test("pilot admission rejects zero provider cost even with a positive customer charge", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "pilot_zero_cost");
    await db.client`UPDATE shipping_quotes SET provider_amount_idr=0 WHERE id='sq_pilot_zero_cost'`;
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000, { maxBookings: 3, budgetIdr: 50000 })).length, 0);
  } finally { await cleanup(); }
});

test("fenced dispatch: stale pre-send attempt cannot mark, block or overwrite the recovered lease", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "fence_stale");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    // Worker A leased and stalled before sending; its lease expired; worker B
    // recovered the same intent. A's answers must now all be refused.
    const [old] = await repo.claimDispatchIntents(1, at(0), 1000);
    const [current] = await repo.claimDispatchIntents(1, at(2000), 60000);
    assert.equal(current.intentId, old.intentId);
    assert.equal(current.attempts, old.attempts + 1);
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(old, "bs_stale"), at(2001)), "stale", "a stale success never overwrites the recovered lease");
    assert.equal(await repo.recordBookingRefused({ ...old, errorCode: "STALE_TEST" }, at(2001)), "stale");
    assert.equal(await repo.recordBookingUnknown({ ...old, errorCode: "STALE_TEST" }, at(2001)), "stale");
    assert.equal(await repo.blockDispatch({ ...old, reason: "STALE_TEST" }, at(2001)), "stale");
    assert.equal((await repo.markDispatchSent(old, at(2001))).sent, false);
    const before = (await db.client`SELECT s.status,s.provider_order_id,i.state,i.attempts FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${old.shipmentId}`)[0];
    assert.equal(before.status, "booking_pending");
    assert.equal(before.provider_order_id, null);
    assert.equal(before.state, "leased");
    assert.equal(Number(before.attempts), current.attempts);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_late_observations WHERE intent_id=${old.intentId} AND provider_order_id='bs_stale'`)[0].n, 1);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_finance_events WHERE shipment_id=${old.shipmentId} AND kind='provider_booked'`)[0].n, 0);
    // The unmatched evidence stops THIS shipment's send ...
    assert.deepEqual(await repo.markDispatchSent(current, at(2002)), { sent: false, blocker: "DISPATCH_OUTCOME_UNRECONCILED" });
    // ... but it is accounting, not a pilot-wide stop: an unrelated shipment is
    // still admitted inside the bounds.
    await seedReadyDispatch(db, repo, "fence_late_competitor");
    const unrelated = await repo.claimDispatchIntents(5, at(3000), 60000, { maxBookings: 10, budgetIdr: 1000000 });
    assert.equal(unrelated.length, 1);
    assert.equal(unrelated[0].orderId, "fence_late_competitor");
  } finally { await cleanup(); }
});

test("fenced dispatch: expired marked attempt retains quota and accepts its own late success", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "fence_marked");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    const bounds = { maxBookings: 1, budgetIdr: 20000 };
    const [lease] = await repo.claimDispatchIntents(1, at(0), 1000, bounds);
    assert.equal((await repo.markDispatchSent(lease, at(100))).sent, true);
    assert.equal((await repo.markDispatchSent(lease, at(200))).sent, false, "only one marker transition");
    await seedReadyDispatch(db, repo, "fence_competitor");
    assert.equal((await repo.claimDispatchIntents(5, at(2000), 60000, bounds)).length, 0);
    const held = (await db.client`SELECT s.status,i.state,i.last_error_code FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(held.status, "booking_unknown");
    assert.equal(held.state, "unknown");
    assert.equal(held.last_error_code, "DISPATCH_OUTCOME_UNKNOWN");
    await repo.markReadyForDispatch({ orderId: lease.orderId, weightGrams: null, actor: "packer" }, at(2001));
    assert.equal(await repo.requeueHeldShipment({ orderId: lease.orderId, actor: "packer" }, at(2001)), false);
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_late_current"), at(3000)), "applied");
    const booked = (await db.client`SELECT s.status,s.provider_order_id,i.state FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(booked.status, "booked");
    assert.equal(booked.state, "complete");
    assert.equal(booked.provider_order_id, "bs_late_current");
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_late_current"), at(3001)), "stale");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_late_observations WHERE intent_id=${lease.intentId}`)[0].n, 0, "exact duplicate of accepted evidence is not an exception");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_pilot_ledger WHERE shipment_id=${lease.shipmentId} AND state='committed'`)[0].n, 1);
    assert.equal((await repo.claimDispatchIntents(5, at(4000), 60000, bounds)).length, 0);
  } finally { await cleanup(); }
});

test("fenced dispatch: legacy lease expiry is uncertain rather than automatically replayable", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "fence_legacy");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    const bounds = { maxBookings: 1, budgetIdr: 20000 };
    const [lease] = await repo.claimDispatchIntents(1, at(0), 1000, bounds);
    await db.client`UPDATE shipment_dispatch_intents SET lease_version=1 WHERE id=${lease.intentId}`;
    assert.equal((await repo.claimDispatchIntents(1, at(2000), 60000, bounds)).length, 0);
    const row = (await db.client`SELECT s.status,i.state,i.last_error_code FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(row.status, "booking_unknown");
    assert.equal(row.state, "unknown");
    assert.equal(row.last_error_code, "LEGACY_LEASE_UNCERTAIN");
    assert.equal((await repo.markDispatchSent(lease, at(2001))).sent, false);
  } finally { await cleanup(); }
});

test("a legacy uncertain attempt folds its late success exactly once by reference", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "fence_legacy_late");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    const bounds = { maxBookings: 1, budgetIdr: 20000 };
    const [lease] = await repo.claimDispatchIntents(1, at(0), 1000, bounds);
    // The old protocol replayed the same reference; the send history is unknown.
    await db.client`UPDATE shipment_dispatch_intents SET lease_version=1, attempts=2 WHERE id=${lease.intentId}`;
    assert.equal((await repo.claimDispatchIntents(1, at(2000), 60000, bounds)).length, 0);
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_legacy_first", { attempts: 1 }), at(3000)), "applied");
    const booked = (await db.client`SELECT s.status,s.provider_order_id,i.state FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(booked.status, "booked");
    assert.equal(booked.provider_order_id, "bs_legacy_first");
    assert.equal(booked.state, "complete");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_pilot_ledger WHERE shipment_id=${lease.shipmentId} AND state='committed'`)[0].n, 1);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_finance_events WHERE shipment_id=${lease.shipmentId} AND kind='provider_booked'`)[0].n, 1);
    // A second provider order under the same reference is duplicate evidence:
    // recorded, audited, never allowed to overwrite the reconciled booking.
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_legacy_second", { attempts: 2 }), at(3001)), "stale");
    const after = (await db.client`SELECT s.provider_order_id FROM shipments s WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(after.provider_order_id, "bs_legacy_first");
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_late_observations WHERE intent_id=${lease.intentId} AND provider_order_id='bs_legacy_second'`)[0].n, 1);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM audit_events WHERE action='shipment.dispatch_late_observation' AND resource_id=${lease.shipmentId}`)[0].n, 1);
  } finally { await cleanup(); }
});

test("an unmatched late booking holds worst-case pilot budget until reconciled, for its own cost only", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "hold_main");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    const [old] = await repo.claimDispatchIntents(1, at(0), 1000, { maxBookings: 1, budgetIdr: 20000 });
    await repo.claimDispatchIntents(1, at(2000), 60000, { maxBookings: 1, budgetIdr: 20000 });
    // Unknown price: an unexplained external booking reserves the whole budget.
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(old, "bs_hold_unknown", { priceIdr: null }), at(2001)), "stale");
    await seedReadyDispatch(db, repo, "hold_competitor");
    assert.equal((await repo.claimDispatchIntents(5, at(3000), 60000, { maxBookings: 10, budgetIdr: 50000 })).length, 0);
    // Audited reconciliation resolves it; admissions resume inside the bounds.
    await db.client`UPDATE shipment_dispatch_late_observations SET resolved_at=now() WHERE provider_order_id='bs_hold_unknown'`;
    assert.equal((await repo.claimDispatchIntents(5, at(4000), 60000, { maxBookings: 10, budgetIdr: 50000 })).length, 1);
    // Known price: it reserves exactly that amount.
    await seedReadyDispatch(db, repo, "hold_known");
    const [knownOld] = await repo.claimDispatchIntents(1, at(4000), 1000, { maxBookings: 10, budgetIdr: 200000 });
    await repo.claimDispatchIntents(1, at(5000), 60000, { maxBookings: 10, budgetIdr: 200000 });
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(knownOld, "bs_hold_known"), at(5001)), "stale");
    await seedReadyDispatch(db, repo, "hold_last");
    assert.equal((await repo.claimDispatchIntents(5, at(6000), 60000, { maxBookings: 4, budgetIdr: 80000 })).length, 0);
    assert.equal((await repo.claimDispatchIntents(5, at(6000), 60000, { maxBookings: 5, budgetIdr: 100000 })).length, 1);
  } finally { await cleanup(); }
});

test("a worker that keeps dying before the send marker exhausts into a recoverable failure", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    const orderId = "unsent_loop";
    await seedReadyDispatch(db, repo, orderId);
    // Five leases in a row expire without ever reaching the send marker.
    let now = Date.now();
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const [lease] = await repo.claimDispatchIntents(1, new Date(now).toISOString(), 1000);
      assert.equal(lease.attempts, attempt, "an unmarked expired lease is reclaimed");
      now += 2000;
    }
    assert.equal((await repo.claimDispatchIntents(1, new Date(now).toISOString(), 60000)).length, 0, "the loop is bounded");
    const dead = (await db.client`SELECT s.status,i.state,i.last_error_code,i.attempts FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.order_id=${orderId}`)[0];
    assert.deepEqual([dead.status, dead.state, dead.last_error_code, Number(dead.attempts)], ["failed", "dead", "UNSENT_LEASE_EXHAUSTED", 5]);
    // Nothing was ever sent, so an operator re-pack starts a fresh budget.
    await repo.markReadyForDispatch({ orderId, weightGrams: null, actor: "packer" }, new Date(now).toISOString());
    const [fresh] = await repo.claimDispatchIntents(1, new Date(now + 1000).toISOString(), 60000);
    assert.equal(fresh.attempts, 1);
  } finally { await cleanup(); }
});

test("an unknown outcome with no provider order is released only by the documented operator procedure, then books once", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    const orderId = "ops_release";
    await seedReadyDispatch(db, repo, orderId);
    const [lease] = await repo.claimDispatchIntents(1, NOW(), 60000);
    assert.equal((await repo.markDispatchSent(lease, NOW())).sent, true);
    assert.equal(await repo.recordBookingUnknown({ ...lease, errorCode: "PROVIDER_TIMEOUT" }, NOW()), "applied");
    const ops = new persistence.PostgresOperations(db, { writesEnabled: true, checkoutAdmission: "enabled", environment: "test" });
    // Nobody may requeue an unresolved outcome, and nothing is re-sent.
    await assert.rejects(() => ops.requeueShipment("packer", "ops-release-blind", orderId, "TEST_ONLY blind requeue"), /held shipment/);
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000)).length, 0);
    // The procedure documented in BITESHIP_ONBOARDING_MANUAL.md section 8,
    // after the operator confirmed in the provider dashboard that no order
    // exists for this reference.
    await db.client.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      await tx`UPDATE shipment_dispatch_intents i SET state='pending', attempts=0, lease_expires_at=NULL, last_error_code='OPS_CONFIRMED_NOT_BOOKED', updated_at=now()
        FROM shipments s WHERE i.shipment_id=s.id AND s.id=${lease.shipmentId}
          AND i.generation=s.dispatch_generation AND i.reference_id=s.reference_id AND i.state='unknown'`;
      await tx`INSERT INTO audit_events (id, actor, action, resource_type, resource_id, occurred_at)
        VALUES (${"aud_" + Math.random().toString(36).slice(2, 14)}, 'packer', 'shipment.dispatch_resolved_not_booked', 'shipment', ${lease.shipmentId}, now())`;
      await tx`UPDATE shipments SET status='held', blocked_reason='OPS_CONFIRMED_NOT_BOOKED', version=version+1, updated_at=now()
        WHERE id=${lease.shipmentId} AND status='booking_unknown' AND provider_order_id IS NULL`;
    });
    // The release itself goes through the role-checked, audited staff command.
    await ops.requeueShipment("packer", "ops-release-confirmed", orderId, "TEST_ONLY provider confirmed no order");
    assert.equal((await db.client`SELECT status FROM shipments WHERE id=${lease.shipmentId}`)[0].status, "ready");
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    await runShipmentDispatch(db, "t");
    assert.equal(calls.posts.length, 1, "one booking after the confirmed release");
    assert.equal((await db.client`SELECT status FROM shipments WHERE id=${lease.shipmentId}`)[0].status, "booked");
    const audit = await db.client`SELECT action FROM audit_events WHERE action LIKE 'shipment.dispatch%' AND resource_id IN (${orderId}, ${lease.shipmentId}) ORDER BY occurred_at`;
    assert.deepEqual(audit.map(row => row.action), ["shipment.dispatch_resolved_not_booked", "shipment.dispatch_requeued"]);
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("a legacy attempt found on a re-armed shipment is held and can still be reconciled", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    // The old requeue re-armed a possibly-sent intent and left the shipment ready.
    await seedReadyDispatch(db, repo, "legacy_rearmed_ready");
    await db.client`UPDATE shipment_dispatch_intents SET lease_version=1, attempts=2
      WHERE shipment_id=(SELECT id FROM shipments WHERE order_id='legacy_rearmed_ready')`;
    // Another inherited a held status around a legacy lease that has expired.
    await seedReadyDispatch(db, repo, "legacy_rearmed_held");
    await db.client`UPDATE shipment_dispatch_intents SET lease_version=1, attempts=1, state='leased', lease_expires_at=now()-interval '1 hour'
      WHERE shipment_id=(SELECT id FROM shipments WHERE order_id='legacy_rearmed_held')`;
    await db.client`UPDATE shipments SET status='held', blocked_reason='LEGACY_BLOCK' WHERE order_id='legacy_rearmed_held'`;
    assert.equal((await repo.claimDispatchIntents(5, NOW(), 60000)).length, 0, "neither is dispatched");
    const held = await db.client`SELECT s.order_id, s.status, s.blocked_reason, i.state, i.last_error_code
      FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id ORDER BY s.order_id`;
    assert.deepEqual(held.map(row => [row.order_id, row.status, row.blocked_reason, row.state, row.last_error_code]), [
      ["legacy_rearmed_held", "booking_unknown", "LEGACY_LEASE_UNCERTAIN", "unknown", "LEGACY_LEASE_UNCERTAIN"],
      ["legacy_rearmed_ready", "booking_unknown", "LEGACY_LEASE_UNCERTAIN", "unknown", "LEGACY_LEASE_UNCERTAIN"],
    ]);
    // The provider did book one of them: it is reconciled once, and the reason clears.
    const reference = (await db.client`SELECT reference_id FROM shipments WHERE order_id='legacy_rearmed_ready'`)[0].reference_id;
    assert.equal(await repo.recoverUnknownBookingByReference({ providerOrderId: "bs_legacy_rearmed", referenceId: reference, priceIdr: 20000, waybillId: null, trackingId: null, trackingUrl: null, courierCompany: "JNE", courierType: "reg", rawStatus: "confirmed" }, NOW()), "recovered");
    const booked = (await db.client`SELECT s.status, s.blocked_reason, s.provider_order_id, i.state FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.order_id='legacy_rearmed_ready'`)[0];
    assert.deepEqual([booked.status, booked.blocked_reason, booked.provider_order_id, booked.state], ["booked", null, "bs_legacy_rearmed", "complete"]);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_pilot_ledger WHERE state='committed'`)[0].n, 1);
  } finally { await cleanup(); }
});

test("fenced dispatch: packing and both requeue paths preserve unresolved attempts", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "fence_requeue");
    const [lease] = await repo.claimDispatchIntents(1, NOW(), 60000);
    assert.equal((await repo.markDispatchSent(lease, NOW())).sent, true);
    assert.equal(await repo.recordBookingUnknown({ ...lease, errorCode: "TEST_UNCERTAIN" }, NOW()), "applied");
    // Simulate an inherited inconsistent held status. Neither current writer
    // may turn the possibly-sent intent back into a dispatchable one.
    await db.client`UPDATE shipments SET status='held' WHERE id=${lease.shipmentId}`;
    await repo.markReadyForDispatch({ orderId: lease.orderId, weightGrams: null, actor: "packer" }, NOW());
    assert.equal(await repo.requeueHeldShipment({ orderId: lease.orderId, actor: "packer" }, NOW()), false);
    const ops = new persistence.PostgresOperations(db, { writesEnabled: true, checkoutAdmission: "enabled", environment: "test" });
    await assert.rejects(() => ops.requeueShipment("packer", "fence-rq", lease.orderId, "TEST_ONLY uncertain outcome"), /reconciliation/);
    const row = (await db.client`SELECT s.status,i.state,i.attempts FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.equal(row.status, "held");
    assert.equal(row.state, "unknown");
    assert.equal(Number(row.attempts), lease.attempts);
    assert.equal((await repo.claimDispatchIntents(1, NOW(), 60000)).length, 0);
  } finally { await cleanup(); }
});

test("a stale refusal cannot clobber a newer attempt and refusals exhaust into a recoverable failure", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "refuse_race");
    const now = Date.now();
    const at = offset => new Date(now + offset).toISOString();
    const [old] = await repo.claimDispatchIntents(1, at(0), 1000);
    const [current] = await repo.claimDispatchIntents(1, at(2000), 60000);
    assert.equal(current.attempts, old.attempts + 1);
    assert.equal(await repo.recordBookingRefused({ ...old, errorCode: "STALE_REFUSAL" }, at(2001)), "stale");
    const untouched = (await db.client`SELECT s.status,i.state,i.last_error_code FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${old.shipmentId}`)[0];
    assert.equal(untouched.status, "booking_pending");
    assert.equal(untouched.state, "leased");
    assert.equal(untouched.last_error_code, null);
    // Each definitive refusal is recorded by the attempt that actually sent.
    let lease = current;
    for (let expected = current.attempts; expected <= current.maxAttempts; expected += 1) {
      const sentAt = at(3000 + expected * 20);
      assert.equal(lease.attempts, expected);
      assert.equal((await repo.markDispatchSent(lease, sentAt)).sent, true);
      assert.equal(await repo.recordBookingRefused({ ...lease, errorCode: "PROVIDER_VALIDATION" }, at(3001 + expected * 20)), "applied");
      const row = (await db.client`SELECT s.status,i.state FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
      const exhausted = expected === current.maxAttempts;
      assert.deepEqual([row.status, row.state], exhausted ? ["failed", "dead"] : ["ready", "pending"]);
      if (!exhausted) [lease] = await repo.claimDispatchIntents(1, at(3010 + expected * 20), 60000);
    }
    assert.equal(lease.attempts, lease.maxAttempts);
    assert.equal((await repo.claimDispatchIntents(1, at(3200), 60000)).length, 0);
    // Operator re-pack starts a fresh attempt budget: a dead intent provably
    // never reached the provider.
    await repo.markReadyForDispatch({ orderId: lease.orderId, weightGrams: null, actor: "packer" }, at(3300));
    const [fresh] = await repo.claimDispatchIntents(1, at(3400), 60000);
    assert.equal(fresh.intentId, lease.intentId);
    assert.equal(fresh.attempts, 1);
  } finally { await cleanup(); }
});

test("the send marker re-validates blockers: a recall landing after the pre-check never reaches the provider", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    const orderId = "ord_marker_race";
    await seedReadyDispatch(db, repo, orderId);
    let recalled = false;
    const client = db.client;
    // Every statement the repository sends through the plain client is seen
    // here, whether as a tagged template or through unsafe().
    const afterStatement = async statement => {
      if (!recalled && statement.includes("END AS blocker")) {
        // The pre-check has just passed; a recall commits before the marker.
        recalled = true;
        await recallReservedLot(db, "marker", orderId);
      }
    };
    const raced = { ...db, client: new Proxy(client, {
      async apply(target, thisArg, args) {
        const rows = await Reflect.apply(target, target, args);
        await afterStatement(String(args[0]?.join ? args[0].join("?") : args[0]));
        return rows;
      },
      get(target, property) {
        if (property === "unsafe") {
          return async (query, values) => {
            const rows = await target.unsafe(query, values);
            await afterStatement(query);
            return rows;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) };
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    await runShipmentDispatch(raced, "t");
    assert.equal(recalled, true, "test must inject the recall after the pre-check");
    assert.equal(calls.posts.length, 0, "a recall that lands before the send marker stops the booking");
    const shipment = (await db.client`SELECT status, blocked_reason FROM shipments WHERE order_id=${orderId}`)[0];
    assert.equal(shipment.status, "held");
    assert.equal(shipment.blocked_reason, "INVENTORY_BLOCKED");
    assert.equal((await db.client`SELECT state FROM shipment_dispatch_intents WHERE shipment_id=(SELECT id FROM shipments WHERE order_id=${orderId})`)[0].state, "pending");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("a worker killed after the provider accepted is never replayed and its late answer folds once", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  const restore = setEnv();
  const originalFetch = globalThis.fetch;
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "killed_after_send");
    // The worker leased and marked its send in the past, then died before
    // recording the provider's answer.
    const start = Date.now();
    const past = offset => new Date(start + offset).toISOString();
    const [lease] = await repo.claimDispatchIntents(1, past(-60000), 1000, { maxBookings: 5, budgetIdr: 100000 });
    assert.ok(lease);
    assert.equal((await repo.markDispatchSent(lease, past(-59500))).sent, true);
    const calls = { posts: [] };
    globalThis.fetch = countingFetch(calls);
    for (let run = 0; run < 3; run += 1) await runShipmentDispatch(db, `killed_${run}`);
    assert.equal(calls.posts.length, 0, "an attempt that may have reached the provider is never POSTed again");
    const held = (await db.client`SELECT s.status,i.state,i.last_error_code FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.deepEqual([held.status, held.state, held.last_error_code], ["booking_unknown", "unknown", "DISPATCH_OUTCOME_UNKNOWN"]);
    // The provider's late answer reconciles the hold exactly once.
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_killed_late"), NOW()), "applied");
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_killed_late"), NOW()), "stale");
    const booked = (await db.client`SELECT s.status,s.provider_order_id,i.state FROM shipments s JOIN shipment_dispatch_intents i ON i.shipment_id=s.id WHERE s.id=${lease.shipmentId}`)[0];
    assert.deepEqual([booked.status, booked.provider_order_id, booked.state], ["booked", "bs_killed_late", "complete"]);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM shipment_dispatch_late_observations WHERE intent_id=${lease.intentId}`)[0].n, 0);
    await runShipmentDispatch(db, "killed_after");
    assert.equal(calls.posts.length, 0, "a reconciled booking is never POSTed again");
  } finally { globalThis.fetch = originalFetch; restore(); await cleanup(); }
});

test("a recall that lands while the booking request is in flight is an audited exception", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, cleanup } = await ephemeral();
  try {
    await seedBase(db);
    const repo = new persistence.PostgresShipmentRepository(db);
    await seedReadyDispatch(db, repo, "ord_inflight");
    const [lease] = await repo.claimDispatchIntents(1, NOW(), 60000);
    assert.equal((await repo.markDispatchSent(lease, NOW())).sent, true);
    // The recall commits after the marker, before the provider answered. The
    // booking exists: it is recorded, and the race is left as audit evidence.
    await recallReservedLot(db, "inflight", "ord_inflight");
    assert.equal(await repo.recordBookingAccepted(syntheticBooking(lease, "bs_inflight"), NOW()), "applied");
    const booked = (await db.client`SELECT status,provider_order_id FROM shipments WHERE id=${lease.shipmentId}`)[0];
    assert.deepEqual([booked.status, booked.provider_order_id], ["booked", "bs_inflight"]);
    assert.equal((await db.client`SELECT COUNT(*)::int AS n FROM audit_events WHERE action='shipment.dispatch_inflight_blocked' AND resource_id=${lease.shipmentId}`)[0].n, 1);
  } finally { await cleanup(); }
});
