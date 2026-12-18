# Business requirements and capability catalogue

## Purpose and business goals

January 2027 minimum viable operations is a delivery objective, not a guaranteed launch. Priorities: make commerce work, make it reliable, automate work, then scale. Yubie needs revenue growth, less administrative work and scalable operations. Discovery reports variable inquiries/transactions (not a verified order count); establish a 30-day baseline before numerical KPIs. Technical planning: 3,000 orders/month, 100/day average, peak test 1,000/day, future 30,000/month; 10 concurrent staff, expansion test 50. These are capacity scenarios, not actual volume or targets.

Four founder functions: CEO commercial strategy, CTO technology, CFO finance, COO logistics/production. Authorized product stewards approve product facts; business authority is configurable and must be confirmed. Production and marketing are existing functions, staff count unknown. Named Google accounts (personal Gmail acceptable if verified), role grants and access separation; no shared credentials.

| Capability | Description and use case | Known limitation |
|---|---|---|
| Product master | Unique immutable product ID/internal SKU, variant/flavor, sizes, units, prices, images, dimensions/weight, approved nutrition/allergens, channel mapping, batch/expiry. A steward publishes verified new variants. | Intended six lines: Flour, Shake, Ppang, Fit, Active, Mie. Existing source offers four; Fit/Active require approval/reconciliation. No invented GS1 barcode or product claims. |
| Direct commerce | Customer chooses goods, validates address, sees eligible shipping quote, pays hosted iPaymu and tracks order. | Actual checkout admission and live acceptance unknown. |
| WhatsApp commerce | Routine FAQ, approved recommendations, price/availability, lead, draft order, quote, payment link, status and handoff. | Official transport and consent, deterministic default, bounded opt-in AI; no authoritative AI money/stock. |
| Sales and CRM | One customer profile (source, type, contact/consent, history, lifecycle, assignee), assisted or B2B pipeline, channel attribution. | No duplicate customer/order IDs; external seller APIs not confirmed. |
| Inventory | Shared immutable movement ledger, reservation, location, batch/expiry, FEFO, quarantine, damage, recall and reconciliation. | One initial location, future temporary/bazaar locations; physical evidence and QC mandatory. |
| Fulfillment | Paid/allocated order goes through readiness, pick, pack, booking and tracking. | Biteship activation, real sandbox pair and pilot required; official marketplace-managed logistics separate. |
| Invoice and finance | Payment evidence, invoice/receipt, balanced journal, fees, settlement and financial reports. | CFO validates opening balances, valuation, chart, recognition before formal reporting. Never fabricate AR/AP. |
| Sheets | Common staff interface for validated commands and projections. | Gateway planned, not database; existing private admin retained until parity and authorization. |
| Procurement/production | Supplier register, PR/PO, receive/invoice/pay; work orders and QC. | Finished goods focus, credit terms, unknown actual balances/MOQ/lead times; no advanced MRP. |
| Management reports | Sales, margin, operations, customer behavior, technical health. | Unknown data shown unavailable, not zero. |

## Business rules

- Base retail price generally same across channels; marketplace markup around 15% configurable, not statutory tax. Promotions, subsidies, actual platform fees, negotiated B2B terms and tax recorded separately. Price snapshots immutable.
- Made-to-order generally; Ppang pre-order. Model ready stock, bundles, cutoff, lead time, capacity, ready date and delivery duration. Derived bundles consume components, not independent stock. Product-specific shipping policies govern shelf life, handling, storage, coverage and eligible carrier.
- Active discovery channels: WhatsApp, offline, exhibitions/bazaars; website direct and WhatsApp P0. Shopee/Tokopedia/TikTok Shop later; official API eligibility, scopes and onboarding, fallback controlled CSV/import; no scraping.
- B2B lifecycle: inquiry → lead → qualified → quote → negotiation → confirmed/PO → invoice/payment request → verified payment → production/stock → fulfillment → follow-up. Lead stage separate from order status.
- Returns, cancellation, refunds, replacements, bonus goods, discount and complaints require reason, policy, evidence and audit. Routine within approved limits only; existing separate approver/execution and no double refund preserved.
- Count, receiving, reserve/release, production allocation, damage, expiry, dispatch, return and stock adjustment all auditable. Expired/quarantined lots not allocated; stock across channels shared with buffer for delayed external inventory sync.
- Procurement: supplier directory; optional MOQ, lead time, terms. Purchase request → PO → receipt → invoice → payment record, including partial payments and due dates. No assumption of debt or zero balance. Production supports external sourcing or internal planned/in-progress/QC/ready/completed with actual material/BOM optional, output, rejected quantity and release evidence.
- Finance: gross sales, discounts, net, fees, tax, actual shipping cost, subsidy, refunds, settlement, COGS and contribution margin separately. Balanced journal plus AP/AR; CFO reconciliation before formal P&L, balance sheet and cash flow.
- Automation operates only within authorized policies. Never auto-authorize payment/refund, price override, purchase, transfer or exceptional adjustment without limits and audit. Use deterministic services for transactions; AI for language and engineering when useful.

## KPI dictionary

| KPI | Calculation/interpretation |
|---|---|
| Net sales | Recognized sales less discounts/returns under CFO policy; reconcile to journal |
| Orders/AOV | Distinct eligible order IDs and net sales per order; state status and period |
| Conversion | Confirmed orders / qualified inquiries of same channel/cohort |
| Gross/contribution margin | Net sales minus COGS; contribution also subtracts applicable variable fees/shipping/subsidy |
| Settlement | Actual provider settlement minus fees/refunds/taxes as applicable |
| Stock/expiry | Eligible available on-hand minus reservations/holds, lot expiry windows |
| Fulfillment | Pending/backlog, duration from explicitly stated start to delivered, failed deliveries |
| Customer | New/repeat, response time, handoff rate, complaints, consent-aware dedup |
| Financial position | Cash, AR/AP, flow, unmatched reconciliation exceptions |
| Technology | Error/job/webhook failure, lag, provider cost, reliability |

Defer forecasting, segmentation, MRP, AI procurement/finance, agent per division, custom departmental dashboards, complex microservices and Kubernetes until measured value.
