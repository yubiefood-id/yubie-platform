# Biteship API notes — pinned 2026-11-01 (Phase 0)

Payload reference pinned from official documentation on 2026-11-01 for contract
fixtures. Re-verify before sandbox acceptance; never hardcode plan limits,
costs, or dates in business logic (ADR-014). No secrets here.

Sources: `biteship.com/en/docs/api/*` (rates/retrieve, orders/create,
trackings/retrieve, webhook/overview) and
`help.biteship.com/hc/en-us/articles/58597705576985` (sandbox simulation),
`.../58382023618329` (webhook guide).

## Transport & auth

- Base origin: `https://api.biteship.com` (path prefix `/v1`). Fixed origin in
  adapter; no arbitrary base URL from config (SSRF rule).
- Auth: `Authorization: Bearer <server-side API key>`.
- Error body: `{ success:false, error:{ code, message, details? } }`.
  Reference-id conflict: code `40002060`, `details` names the conflicting
  `order_id`, `waybill_id`, `reference_id` — this is the recovery lookup we can
  use when a create outcome is ambiguous.

## POST /v1/rates/couriers

Request: `origin_postal_code | origin_latitude/origin_longitude |
origin_area_id` (one-of; coordinates required for instant), same for
`destination_*`; `couriers` string (`company:service,company:service`);
`courier_insurance` number; `items[]` with `name, description, category
(food_and_drink, frozen_food, ...), sku, value, quantity, weight` (grams) and
optional `height/length/width` (cm).

Response `pricing[]`: `company, courier_code, courier_name,
courier_service_code, courier_service_name, description,
available_collection_method` (`["pickup","drop_off"]` — **filter to pickup**),
`available_for_cash_on_delivery, available_for_proof_of_delivery,
available_for_instant_waybill_id, available_for_insurance, currency,
duration` (e.g. "2 - 3 days"), `shipment_duration_range,
shipment_duration_unit, service_type, shipping_type, shipping_fee,
shipping_fee_discount, shipping_fee_surcharge, insurance_fee,
cash_on_delivery_fee, price` (final), `tax_lines, type` (service tier code
like `ctc`, `reg`, `best`, `deno`).

## POST /v1/orders (booking)

Required: `origin_contact_name/phone/address`, `destination_contact_name/
phone/address`, `courier_company`, `courier_type`, `delivery_type`
(`now` | `scheduled` + `delivery_date` YYYY-MM-DD + `delivery_time` HH:mm),
`items[]` (same shape as rates; category `food_and_drink`/`frozen_food`).
Optional: `origin_collection_method` (`pickup` default — set explicitly),
`origin/destination_postal_code|coordinate|area_id` (one-of; **coordinates
required for instant**), `courier_insurance`, `reference_id` (**unique per
order**), `order_note`, `metadata`, `tags`.

Response: `id` (provider order id), `draft_order_id, reference_id, items,
price, currency, tax_lines, status` (e.g. `confirmed`), `courier{ tracking_id,
waybill_id, company, type, insurance{amount,fee}, link, routing_code, driver_*
}` (driver null at booking), `destination{cash_on_delivery, proof_of_delivery}`,
`delivery{datetime, type, distance, distance_unit}`.

Staging-mode orders behave like live ones but no physical pickup happens.

## Order status values (Trackings docs + webhook FAQ)

`pending, confirmed, being_picked_up, picked, in_transit, delivered,
cancelled, lost, returned, cancelled_by_admin, cancelled_by_shipper, draft`.

Mapping to our neutral Shipment status lives in the adapter, not the domain.

## GET /v1/trackings/{courier}/{waybill}

→ `{ success, message, object, id, courier, waybill_id, marks,
history[{ id, status, updated_at, note, city }] }`. Supported couriers incl.
JNE, J&T, SiCepat, Lion Parcel, AnterAja, SAP, Nex Golang, IDL, Paxel, GoSend,
Grab, Lalamove, Borzo, Deliverry, JasaOngkir, MILE, NSP, Royal,
WestBorneo, Padala, First, Star, Xpedit, Karunia, Sonya, Rapido, AlfaTime,
SiCepat Cargo, JNE Trucking.

## Webhooks

- Events: `order.status`, `order.waybill_id`, `order.price`.
- Delivery: HTTPS POST JSON. Security model: **merchant-configured static
  "Headers Signature Key + Secret" header pair** (dashboard). No HMAC —
  compare constant-time; do not invent a signature scheme (ADR-014 §step 9).
- `order.status` example fields: `event, courier_tracking_id,
  courier_waybill_id, courier_company, courier_type, courier_driver_name,
  courier_driver_phone, courier_driver_photo_url,
  courier_driver_plate_number, courier_link, order_id, order_price, status`.
- `order.price`: `event, order_id, courier_tracking_id, courier_waybill_id,
  price, shipping_fee` (docs example misspells `shippment_fee` — parse
  tolerantly), `cash_on_delivery_fee, proof_of_delivery_fee, status`.
- `order.waybill_id`: `event, order_id, courier_tracking_id,
  courier_waybill_id, status`.
- Payloads key on `order_id` (provider id); `reference_id` may be absent —
  authoritative GET closes disputes.

## Sandbox activation (owner/operator steps — BLOCKED_EXTERNAL until account exists)

Before the production key is activated, Biteship requires proof the system
handles status changes: create a test order via API, **simulate one order to
DELIVERED and one to CANCELLED** (order detail → Simulate), submit evidence
(order ids) to Biteship support for production activation. Production key is
unusable until approved.

## Open items to verify at activation time (never assume)

- Starter-plan quotas (announced: 100 shipments/month, 3 active couriers, 2
  origins; help-center article is login-gated) — owner checks dashboard.
- Wallet/billing balance mechanics and top-up lead time.
- Exact webhook header key configured in the merchant dashboard.


## Live sandbox verification — 2026-11-02 (owner-provided test key, never committed)

Proven against `https://api.biteship.com` (account "yubiefood", test key):
- **`couriers` is REQUIRED** on `POST /v1/rates/couriers` for this account:
  omitted/empty → error `40001002`. Wired as `BITESHIP_COURIERS` (required
  for any active mode).
- **`courier_service_code` is the per-company TIER code** (`reg`, `ez`,
  `best`, `jtr`), NOT globally unique — the service identity is
  (company, code). Booking `courier_type` = that tier code. Our quotes store
  the pair and booking sends `courier_company` + `courier_type` accordingly.
- Entitled couriers returning rates on the Sumedang→Bandung lane: jne
  (reg 9000 / jtr 60000), jnt (ez 8000), sicepat (best 13000), lion
  (reg_pack 10500), sap (reg 12000). All pickup-capable except none excluded;
  instant couriers absent without coordinates (as expected).
- Order lifecycle receipt: create → `confirmed` (price 9000, waybill
  `WYB-1793558546373`, tracking id + dev tracking link), retrieve →
  confirmed, `POST /v1/orders/{id}/cancel` with empty body → `cancelled`
  (default reason), retrieve confirms `cancelled`.
  Evidence order id (safe to store): `6ae788129a30646864504949` (cancelled).
- `GET /v1/trackings/{courier}/{waybill}` returns `success:false` in the
  sandbox environment — live tracking needs the production environment.
- Biteship activation requires one DELIVERED + one CANCELLED simulated
  order: the cancel half is proven via API above; the Delivered simulation
  is a dashboard action (owner, one click) per Biteship's help guide.
Reproducible via the manual workflow `.github/workflows/biteship-sandbox-probe.yml`
(environment `biteship-sandbox`, secret `BITESHIP_SANDBOX_API_KEY`).

## Public-contract re-verification — 2026-12-24 (COM-03, documentation pages only)

Read from the public documentation; **no provider request was made and no
account setting was observed**. Account-specific behaviour stays UNKNOWN.

Sources: `biteship.com/en/docs/api/webhook/overview`,
`/en/docs/sandbox`, `/en/docs/api/orders/overview`,
`/en/docs/api/orders/retrieve`, `/en/docs/api/orders/error`, `/en/docs/errors`,
`/en/docs/api/changelog`.

Confirmed, matching the adapter:

- Webhook authentication is a dashboard-configured key and secret, sent as one
  header (key as the name, secret as the value). There is no HMAC.
- Adding a webhook sends an **empty-body** verification POST that must get a
  2xx. Our route answers 202 to an unparseable body, so registration succeeds.
- `POST /v1/orders` returns `40002060` when a reference id was already used.
- `GET /v1/orders/:id` returns `reference_id` (documented as nullable). There
  is no endpoint to retrieve an order by reference.
- `POST /v1/orders/:id/cancel` exists. The status table marks `confirmed`,
  `scheduled`, `allocated` and `picking_up` as still deletable; from `picked`
  onward an order is not. Eligible cancel statuses are therefore a provider
  question, not something to infer.
- Monthly Orders quota has no overage: `422` / `42200000` stops the order.

Not in our earlier notes:

- **Retries are off by default.** With retries on, at most three follow-ups are
  sent 1, 5 and 30 minutes after the first attempt, carrying the same
  `X-Biteship-Delivery-Id`. A missed event therefore cannot be assumed to be
  redelivered; recovery has to come from an authoritative read.
- Every delivery carries `X-Biteship-Delivery-Id` and
  `X-Biteship-Delivery-Attempt`. The endpoint must answer within 45 seconds.
- Webhooks originate from `43.218.194.247`.
- Changelog 2026-11-23: create order returns `40002070` for a courier that is
  not activated in Courier Integration (rates return `40001070`).

Open discrepancies — recorded, **not changed**. Each needs provider
confirmation, fixtures and independent review before the adapter is altered:

1. **Order status vocabulary.** The Order API documents `confirmed,
   scheduled, allocated, picking_up, picked, cancelled, on_hold, in_transit,
   dropping_off, return_in_transit, returned, rejected, disposed,
   courier_not_found, delivered`. The adapter maps `confirmed, being_picked_up,
   picked, in_transit, delivered, cancelled, cancelled_by_admin,
   cancelled_by_shipper, lost, returned`. `picking_up` is not mapped, and the
   adverse outcomes `courier_not_found`, `rejected` and `disposed` are
   currently ignored rather than raised as exceptions. They are counted and
   logged as unmapped; nothing is guessed.
2. **Throttling.** The adapter treats `429` (and `409`) as an unknown outcome
   and holds the dispatch. The Errors page describes `429` as throttling with
   "wait and retry". Which reading is right decides whether a throttled create
   is retried or held for reconciliation.
3. **Error body shape.** The adapter reads `error.code`. The Errors page shows
   a plain string `error` for generic 4xx responses and a top-level numeric
   `code` for subscription errors. If order errors ever arrive in either of
   those shapes, the reference-conflict recovery is not recognised and the
   response is treated as a plain refusal.
