# Google Sheets control plane — proposed schema registry

Eight role-scoped workbooks; one Core gateway. Audit existing Sales Pipeline and connector before creating or replacing workbooks. No workbook provisioning or live writes are implied by this design.

## Shared schema and access

Every managed row: record_id, version, source_updated_at_utc, projected_at_utc, sync_status. Stable IDs not row numbers. Command: command_id, type, target_id, expected_version, validated payload, server-verified actor, status, receipt/error/audit reference. Protect headers and projections; not a security boundary. IDR integer amount, ISO UTC timestamps, explicit UOM, blank is unknown. R = read projection; C = editable request (validated command only). Do not trust editor-provided actor/status, sheet formulas, raw imports or duplicate ID.

## Workbook and tab registry (60 tabs)

| Workbook / accountable owner | Tab | Mode | Business columns (in addition to common metadata) |
|---|---|---|---|
| 00 Executive · CEO | Overview | R | metric, period, value, unit, freshness |
| 00 | Revenue | R | channel, period, net_sales, orders, AOV |
| 00 | Margin | R | period, COGS, gross, contribution |
| 00 | Operations | R | pending, backlog, expiry, delivery_time |
| 00 | Customer | R | qualified, conversion, repeat, complaints |
| 00 | Decisions | C | decision_id, owner, due, approval_ref |
| 01 Sales & CRM · Sales | Pipeline | R | lead_id, stage, owner, next_action |
| 01 | Customers | R | customer_id, type, consent, source, scoped contact |
| 01 | Leads | C | lead_id, source, qualification, assigned_role |
| 01 | Orders | R | order_id, channel, order/payment status, total |
| 01 | Order Items | R | order_id, line_id, sku, quantity, price_snapshot |
| 01 | Quotation | C | quote_id, lead_id, lines, valid_until, policy_ref |
| 01 | WhatsApp Inbox | R | case_id, priority, owner, last_activity |
| 01 | Offline & Bazaar | C | external_id, location, sku, qty, evidence_ref |
| 02 Product Master · Product/QC | Products | C | product_id, family, name, status |
| 02 | Variants | C | sku, product_id, flavor, size, UOM, barcode_optional |
| 02 | Pricing | C | sku, base_idr, channel, markup, effective_date |
| 02 | Bundles | C | bundle_sku, component_sku, qty |
| 02 | Shipping Profiles | C | sku, weight_g, dimensions_cm, transit_limit |
| 02 | Product Truth | C | sku, field, approved_value, evidence_ref |
| 02 | Channel Listings | C | channel, external_sku, sku, listing_ref |
| 02 | Publication Log | R | product_version, published_at, actor_ref |
| 03 Inventory · COO | Availability | R | sku, location, on_hand, reserved, held, available |
| 03 | Lots | R | lot_id, sku, expiry, QC, location, status |
| 03 | Movements | R | movement_id, lot_id, type, delta, reason |
| 03 | Reservations | R | order_id, lot_id, qty, state |
| 03 | Receipts | C | receipt_id, sku, lot, qty, evidence_ref |
| 03 | Counts & Adjustments | C | count_id, lot, counted_qty, freeze_ref |
| 03 | Expiry & Recall | C | lot_id, hold_reason, case_id |
| 04 Fulfillment & CS · COO | Ready Queue | R | order_id, paid, allocation, ready_at |
| 04 | Pick Pack | C | order_id, package_id, lot, qty, packed_at |
| 04 | Shipments | R | shipment_id, order_id, provider_status, tracking_ref |
| 04 | Delivery Exceptions | C | shipment_id, case_id, reason, action |
| 04 | Returns | C | return_id, item, condition, decision_ref |
| 04 | Complaints | C | case_id, order_id, severity, owner, resolution |
| 04 | Handoff | R | case_id, state, owner_role, last_event |
| 04 | Customer Notifications | R | event_id, channel, template_ref, delivery_state |
| 05 Finance · CFO | Payments | R | payment_id, order_id, status, amount, provider_ref |
| 05 | Invoices | R | invoice_id, order_id, number, status, total_idr |
| 05 | Settlement | C | statement_id, ref, gross, fees, net, recon |
| 05 | Journal | R | entry_id, account, debit, credit, effective_date |
| 05 | Chart of Accounts | C | account_code, class, active, policy_ref |
| 05 | AR & AP | R | counterparty_id, invoice_ref, due, balance |
| 05 | Expenses | C | expense_id, account, amount, evidence_ref, approval |
| 05 | Refunds | C | refund_id, payment_id, amount, reason, approval |
| 05 | Financial Reports | R | type, period, metric, value, recon_status |
| 06 General Ops · COO | Suppliers | C | supplier_id, terms, optional MOQ/lead_time |
| 06 | Purchase Requests | C | request_id, sku, qty, approval_ref |
| 06 | Purchase Orders | C | PO_id, supplier_id, lines, expected_date |
| 06 | Goods Receipts | C | receipt_id, PO_id, lot, qty, evidence_ref |
| 06 | Production Plan | C | work_order_id, sku, qty, ready_date, operator |
| 06 | Production Output & QC | C | work_order_id, lot, actual_qty, rejected_qty, QC_ref |
| 06 | Campaigns & Attribution | C | campaign_id, source, spend, start, end |
| 07 System Ops · CTO | Integration Health | R | adapter, environment, status, observed_at |
| 07 | Sync Jobs | R | job_id, workbook, watermark, lag, status |
| 07 | Command Receipts | R | command_id, result, error_code, audit_ref |
| 07 | Exceptions | C | case_id, severity, resource_id, owner |
| 07 | Access Requests | C | request_id, role, justification, approval_ref |
| 07 | Release & Evidence | R | SHA, environment, verdict, receipt_ref |
| 07 | Cost & Backup | R | category, period, cost, backup_age, restore_result |

P0: 01–04, 07. P1: 00, 05, 06; minimum finance transaction capture remains P0. Counts 6+8+8+7+8+9+7+7 = 60. Share each workbook by business need; sensitive finance/customer tabs restricted or further partitioned. Do not expose full conversation or payment secrets.

## Command and sync process

~~~mermaid
flowchart LR
  Staff --> Auth[Verified identity and roles]
  Auth --> V[Schema and expected version]
  V --> DB[(Core transaction + receipt + audit + outbox)]
  DB --> W[Projection jobs]
  W --> Sheets[Sheets batch update]
  Sheets --> Rec[Freshness and reconciliation]
~~~

1. Confirm approved Google project, scopes and named identity. Separate projection service identity from authenticated operator commands; an edit trigger alone does not prove actor. Prefer authenticated command UI/side panel or validated intake if identity isn't available.
2. Audit existing workbook, owner, formulas, IDs, classification and sanitized mapping; preserve original. Version schema, enforce types/ranges, reject duplicates, sanitize formula injection, validate required fields. Never execute imported formulas.
3. Shadow read-only projections; batch upsert by ID and version, bounded retry/backoff for quota; watermark and compare counts, totals and versions. Mark stale, not current.
4. Enable narrow commands after review. Same command ID and hash returns existing receipt, changed payload conflicts; compare target version and authorization atomically. On stale conflict, reload and submit newly authorized changed intent; no last-write-wins.
5. For quota/outage, queue projections and show freshness; checkout is independent. Pause invalid schema/permission writer, resolve root cause, replay watermark, reconcile missing/extra IDs. Recheck revoked permission on replay.

Example: CMD-DEMO-01 proposes count for LOT-DEMO-01 version 4; backend confirms freeze, evidence and separate approver. If version 5 exists, return conflict rather than overwrite.

Acceptance: role/isolation and revocation, changed headers, duplicate/replayed commands, stale version, malformed payload/formula injection, data leakage, outage, quotas and replay, sync lag, and reconciliation. Production acceptance is separate from fixture tests.
