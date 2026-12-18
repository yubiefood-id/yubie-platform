# Domain model, API and event contracts

## Model design

The following logical model refines existing code; proposed additions must be mapped to actual schema and reviewed, not built as duplicate tables. SQL migration files 0001–0028 and domain/application ports are authoritative as-built references.

~~~mermaid
erDiagram
  PRODUCT ||--o{ SKU : has
  SKU ||--o{ LOT : stocked
  LOCATION ||--o{ LOT : contains
  LOT ||--o{ MOVEMENT : records
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ ORDER_LINE : contains
  SKU ||--o{ ORDER_LINE : priced
  ORDER ||--o{ RESERVATION : allocates
  LOT ||--o{ RESERVATION : holds
  ORDER ||--o{ PAYMENT : attempts
  ORDER ||--o{ INVOICE : documents
  ORDER ||--o{ SHIPMENT : fulfills
  ORDER ||--o{ JOURNAL_ENTRY : posts
  CUSTOMER ||--o{ LEAD : generates
  SHIPMENT ||--o{ PROVIDER_EVENT : observes
  JOURNAL_ENTRY ||--|{ JOURNAL_LINE : balances
~~~

| Aggregate / logical fields | Constraints and ownership |
|---|---|
| Product, SKU, ProductVersion, ChannelListing | Immutable IDs; unique SKU and external channel mapping; versioned approved facts and price; no publication without evidence |
| Customer, Consent, Lead, Quotation | Dedup verified identities; restricted contact data, consent history, unique source external ID; quote validity and version |
| Order, OrderLine, CheckoutIntent | Stable canonical ID and channel+external ID unique; snapshot server prices/discount/shipping/tax/currency; authorized customer or guest; opaque public token |
| Payment, PaymentEvent | Multiple attempts may exist but one valid payment policy; unique provider transaction identity; amount, currency, merchant, reference evidence; ambiguous and multiple-success exception; no direct edits |
| Lot, Location, Movement, Reservation | Unique lot per SKU/location, immutable movements; available only eligible released stock less reservation; FEFO and expiry/QC; atomic reserve/release and audit |
| ProductionWorkOrder, QCRecord | Planned/actual qty, lead time, ready time, lot, approved release and operator; no readiness without QC |
| Shipment, Quote, DispatchIntent, ShipmentEvent | Quote consumed once, correct policy version/expiry; unique stable provider reference per order/package/generation; lease and send marker; unknown outcome reconciled |
| Invoice, Refund, Settlement | Number and policy snapshot, evidence, dedupe, refund authorization; do not issue contradictory or duplicate records |
| JournalEntry, JournalLine, Account | Integer IDR; sum(debit)=sum(credit) per posted entry; append/reversal, source unique; CFO-reviewed chart/recognition |
| StaffGrant, OpsRequest, Audit, CommandReceipt | Verified named actor; permission, policy, expected_version, idempotency; separate required approver and append-only provenance |
| Inbox, Outbox, ProjectionCheckpoint | Unique provider/event or logical command identity, bounded retry, immutable causation, dead-letter/exception and replay |

Invoice, comprehensive journal, Sheets registry, canonical product/CRM extensions are target capabilities; confirm existing code coverage first.

## State machines

Existing source order states: draft → pending_payment → paid → processing → shipped → completed; cancelled as allowed by domain policy. Existing payment states: pending → succeeded/failed/expired/cancelled, refunded via authoritative workflow. These are source vocabulary, not permission to jump states. Late success after terminal or duplicate successes raise Finance exceptions; never silently reopen or rebook.

Shipment source vocabulary includes not_ready, ready, booking_pending, booking_unknown, booked, pickup_pending, picked, in_transit, delivered, held, failed, cancelled, returned. Valid transitions follow [shipping domain](../../packages/domain/src/shipping.ts); held/failed retry only as permitted. Booking unknown forbids blind repeat POST; signed/authoritative late evidence reconciles exact reference; a fresh dispatch generation needs authorized and proven previous resolution. Booked does not satisfy physical pick. Recheck hold/recall/payment/policy/readiness atomically at send marker. Quote expiry/repricing requires new customer confirmation as applicable. Keep pilot quotas atomic.

Lead: new → contacted → qualified → quotation → negotiation → won/lost. This is a proposed pipeline, not payment state. Production: planned → in_progress → QC → ready → completed; rejected output quarantined. Invoice/journal state is independent of fulfillment.

## Existing HTTP boundary (source at baseline)

See [API implementation](../../apps/api/src/index.ts) and customer route modules. Exact request bodies and errors come from existing validation/handlers; do not treat proposed examples below as deployed endpoints.

| Method and route | Purpose / security |
|---|---|
| GET /healthz, /readyz | Read-only liveness and readiness, verify release identity |
| GET /v1/catalog, /v1/catalog/availability | Server-approved catalog/projection |
| GET /v1/shipping/coverage; POST /v1/shipping/rates | Eligible coverage and server quote |
| POST /v1/checkouts/quote; POST /v1/checkouts | Server pricing and idempotent checkout, independent admission gate |
| GET /v1/checkouts/session, /v1/checkouts/current | Customer's bound checkout recovery/status |
| GET /v1/auth/session; POST /v1/auth/google, /v1/auth/logout | Auth/session; proxy and named identity boundaries |
| POST /v1/b2b-leads, /v1/waitlist, /v1/newsletter | Validated lead and consent |
| POST /v1/webhooks/ipaymu, /v1/webhooks/biteship | Provider-authenticated inbox and reconciliation |
| POST /v1/webhooks/xendit/payment-session | Legacy provider path; not approval to activate |

Non-webhook /v1 routes are protected by server proxy authorization with further customer session/ownership as applicable. Keep staff identity separate. Provider event auth follows provider-specific contract; no arbitrary callback trust or destination.

## Proposed command API (design, not deployed)

Rather than invent new business services, wrap existing operations ports. Example route naming subject to contract review: POST /v1/ops/commands; GET /v1/ops/commands/{commandId}; GET /v1/ops/projections/{view}. Staff auth/role and access scope mandatory. Use stable versioned schemas, reject unknown/scoped fields; never return raw provider secrets.

Synthetic example body:

~~~json
{
  "schemaVersion": 1,
  "commandId": "CMD-DEMO-01",
  "type": "inventory.count.propose",
  "targetId": "LOT-DEMO-01",
  "expectedVersion": 4,
  "payload": {"countedQuantity": 12, "evidenceRef": "TRAINING-ONLY"}
}
~~~

Actor determined from verified session, not body. A receipt contains command ID, accepted/rejected/pending status, resource ID, resulting version and safe error/audit reference. A submitted request is not applied stock. Proposed error semantics: 400 invalid schema, 401 unauthenticated, 403 disallowed, 409 version/idempotency conflict, 422 business rule, 429 quota, 503 temporary unavailable. Existing endpoints may differ; map explicitly, never weaken controls.

## Durable event contract

Proposed events: order.confirmed.v1, payment.verified.v1, inventory.reserved.v1, invoice.issued.v1, production.ready.v1, fulfillment.packed.v1, shipment.booked.v1, shipment.delivered.v1, settlement.reconciled.v1, customer.consent.changed.v1, ops.command.applied.v1. Reconcile with existing outbox names before registering. Envelope: event_id, event_type, schema_version, occurred_at_utc, aggregate_id/version, correlation_id, causation_id, actor/source, minimized payload. Consumers dedupe stable identity, compare version, never assume ordering.

~~~text
verify webhook -> durable inbox transaction -> acknowledge -> job -> provider lookup
business state + audit + receipt + outbox -> COMMIT -> asynchronous delivery
~~~

If DB fails before durable capture, respond per contract as retryable; do not acknowledge lost work. Retry with exponential backoff and jitter for retryable outcomes, bounded attempts, dead-letter/exception, manual approved replay. For remote create ambiguity, reconcile identity and provider outcome, not blind retry. Tests cover duplicate/reorder/concurrent calls, signature mismatch, unauthorized states, crash before/after commit, unknown outcome, expired quote and replay.

## Migration and accounting example

Add nullable/new fields or compatible tables, backfill idempotently, verify counts and invariant queries, then enforce constraints; test old to new and fresh install before release. Never run destructive rollback on a production DB. Synthetic sale: IDR 100000 product + 10000 shipping − 5000 discount = 105000 customer payment (tax omitted only for example); separately record fees, actual shipping and recognized revenue/COGS, not as gross cash received. Actual journal accounts/tax/recognition require CFO policy. A balanced entry and matched settlement must both be verified.

## Courier quote selection

A courier option belongs to the checkout request that produced it. When the request changes, hide the previous rate and withhold its ID from submission. For paid delivery, wait for a matching rate before enabling payment. Returning to the original address also requires a fresh quote, even if the text is identical. A free-delivery quote must omit any previous courier ID. The server still validates eligibility, amount and expiry. See [checkout](../../apps/web/components/checkout/checkout-view.tsx) and the [delayed replacement regression](../../e2e/mock/checkout-location.spec.ts).

After a Places selection, display the label without issuing another autocomplete call. Reopen suggestions on the next edit. [Mock checkout tests](../../e2e/commerce.spec.ts) check that the list stays closed through the debounce interval and a disabled submission reaches the server fixture exactly once. [Synthetic commerce fixtures](../../e2e/support/synthetic-commerce.ts) block external Maps SDK traffic. Validate actual map rendering separately in an authorized provider environment.
