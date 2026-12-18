# Operator handbook

This guide is for nontechnical staff. The eight Google Sheets workbooks are the **planned** operating interface, not an assertion that they exist. Until CTO confirms onboarding, use approved existing channels and [private admin/intake instructions](../operations/ADMIN_OPERATIONS.md) if authorized. Examples are fictional.

## First day

1. Ask your manager for the correct role/workbook and training environment.
2. Sign in with your named Google account. Do not share or store passwords in Sheets.
3. Verify environment, tab permissions, latest sync and assigned work. If you cannot access something, request the narrow role; do not copy entire data.
4. Search by canonical ID (order, lead, SKU, case). Submit editable requests through approved command gateway; never edit computed payment or stock fields.
5. Wait for receipt; retry with the same command ID for same content, not a second new request. Resolve conflicts by reloading and comparing current version.

## Sales and order intake

1. Record customer source and consent, search for an existing customer; create a lead only for inquiry.
2. Qualify, quote approved products/price, confirm customer terms and B2B PO if applicable.
3. When direct checkout is enabled, guide customer to [Yubiefood.com](https://yubiefood.com/): select goods, confirm address/pin, receive eligible shipping quote and use hosted payment. If not available, use existing approved fallback.
4. Record order ID and verified payment status. Redirect or screenshot is not proof. Finance checks authoritative evidence.
5. Pass paid/eligible order to inventory/production. Record follow-up. Offline/bazaar or marketplace import keeps original external order identity.

Example: LEAD-DEMO-01 → QUOTE-DEMO-01 → ORDER-DEMO-01 pending payment → verified paid; the lead is not itself a sale.

## Product and inventory

1. Create a draft SKU with actual variant, unit, package, approved price, QC evidence and logistics profile; product steward and authorized approver review.
2. Receive goods: record location, SKU, counted quantity, lot, expiry and QC evidence. Quarantine unsafe/uncertain goods; approved FEFO allocates first eligible expiring lot.
3. For count/adjustment, follow verified intake, database freeze, separate QC approval, apply and receipt process in [admin guide](../operations/ADMIN_OPERATIONS.md). Do not falsify timestamps or count reserved units twice. Pending intake is not posted stock.
4. Review on-hand, reserved, eligible and held stock. A bundle of seven sachets consumes seven singles, unless separately approved as physical packaging.
5. Escalate damage, expiry or recall; hold affected lots, identify related orders, record approved actions and evidence.

## Production and dispatch

1. Check eligible paid order and allocation, production cutoff, ready date and responsible operator.
2. Record output and rejected quantity, batch and QC. Do not mark ready until release.
3. Pick allocated lots, pack, verify package, address and delivery eligibility. Submit packing/readiness command.
4. Backend books only under valid policy, payment, product readiness and mode. A booked courier is not physical pickup.
5. Check tracking status; on uncertain booking, keep case open and reconcile — do not create another booking.
6. On authoritative delivery, complete eligible order, notify customer, review ledger and exceptions. Manual fallback must be authorized and one fulfillment path only.

## Finance

1. Review pending/ambiguous payments; compare amount, currency, merchant, reference and provider evidence; request authorized reconciliation.
2. Review invoice/receipt, actual settlement, fees, discount, tax, subsidy and COGS; discrepancies are exceptions, not edits to confirmed amounts.
3. For complaint/refund/return, record ID, reason, amount, authorization, evidence and outcome. Separate requester and approver as required. Actual refund evidence determines money state; return stock only after QC and ledger movement.
4. Record supplier invoice, due date and actual partial/full payment; opening balances verified by CFO.
5. Each day review unmatched settlements, unpaid orders, unresolved holds and receivables/payables; financial reports only as reliable as reconciled data.

## WhatsApp service

1. Identify customer before revealing order information; use approved catalog, no speculative health claims.
2. Bot handles routine permitted conversations; use human handoff for explicit request, food-safety complaint, uncertain query or special negotiation. Pause bot while human owns case.
3. Reply via designated sender, consent/window/templates; no mass unsolicited outreach.
4. Record case priority, owner, next action, resolved status; retain minimal necessary customer data.

## Daily/weekly rhythm

| Cadence | Who and what |
|---|---|
| Morning | COO/sales: sync, paid queues, stock holds, complaints |
| Throughout day | Operators: lifecycle and receipts, exceptions, follow-up |
| End of day | Finance/COO: payment/settlement reconciliation, production backlog, deliveries |
| Weekly | Founder team: revenue, margin, conversion, stock, response time, cost/health |
| Monthly | CFO/COO/CTO: actual balances, counts, access, backup/restore and acceptance |

See [troubleshooting and FAQ](11-support-reference.md) for failed or pending actions. Never publish customer data or credentials in Git issues.
