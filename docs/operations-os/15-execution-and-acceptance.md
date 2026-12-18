# From an order to an acceptance decision

CTO and operations leads · 18 December 2026 · [source baseline](13-recovery-baseline.md) at 43e3acf2e6cca527e7dec8e9811ee7b32edb1d84

Use this procedure with the [single backlog](09-roadmap-acceptance.md). All 22 gates below start **unverified for live acceptance** in this snapshot. A passed local test applies only to its input and environment. The CTO records technical evidence. The responsible operator confirms the business outcome.

## Choose the next change

1. Recover the existing work item, reviewer, base, approval scope and active worktrees. Record a single owner for each code path or migration. Read the latest decision and [provider constraints](14-provider-contracts.md).
2. Define a failing example, expected business result, excluded side effects, rollback and exact test command. Example — a same-day quote with an opaque code must never appear as a scheduled service.
3. Reproduce on the pinned parent, add the regression, then change the smallest responsible component on an isolated branch. Keep unrelated experiments and production data out of the diff.
4. Run focused and full validation. Give the independent reviewer the exact commit, failure case and redacted receipts. On a change of SHA repeat affected checks and review. Preserve a failed result even after correction.
5. Close an implementation item after verified merge and linked tests. Close the operational gate only after the required environment, approvals and business reconciliation are evidenced. File any exception against the original backlog item.

## Reproduce locally

Follow [setup](10-engineering-release.md) for Node, npm, Playwright and an isolated disposable PostgreSQL database. Check the database target privately before migrations. Use fake transports, local origins and synthetic identities. Stop on the first nonzero exit. Compare the checkout's [scripts](../../package.json) and [CI](../../.github/workflows/ci.yml) before relying on this sequence.

~~~bash
git status --short --branch
git rev-parse HEAD
npm ci
npm run build
npm run db:migrate
npm run db:seed
node --test packages/integrations/tests/biteship.test.mjs apps/worker/tests/growth-email.test.mjs
node --test apps/api/tests/api-ipaymu-webhook.test.mjs packages/application/tests/reconcile-payments.test.mjs packages/application/tests/inventory.test.mjs apps/api/tests/shipment-tracking.test.mjs
npm run check
npm run test:e2e -- e2e/mock/checkout-location.spec.ts e2e/mock/checkout-address-search.spec.ts e2e/mock/checkout-resilience.spec.ts
~~~

Record executed, skipped and failed counts separately. A missing browser or database is an environment failure. Restore prerequisites, then rerun the same command. For migration tests, compare an empty DB and a sanitized upgrade from the last deployed schema. Exercise two concurrent workers, a killed worker after remote acceptance and redelivery after restart. Verify persisted rows, unique keys, totals and side-effect counts. CI must also cover security and container checks.

## Gate procedures

| Gate and owner | Exercise | Pass evidence and stop condition |
|---|---|---|
| A01 Sales | Place one authorized website order, refresh and revisit status | One order through delivery, traced to payment, allocation, invoice and settlement. Stop on divergent IDs |
| A02 Sales | Search, move pin, deny location, correct address, change district | Customer confirms final location and quote refreshes. Block stale or unsupported addresses |
| A03 Finance | Compare [callback tests](../../apps/api/tests/api-ipaymu-webhook.test.mjs) with authenticated provider lookup. Replay and send a wrong amount in isolation | One verified transition, mismatch held, redirect alone stays unpaid |
| A04 Logistics | Genuine sandbox A, obtain eligible rate, book once, track to delivered | Distinct provider reference, inbox, ordered state history and delivered lookup agree |
| A05 Logistics | Genuine sandbox B, cancel an eligible second order. Exercise repeated events and ambiguous response recovery | Confirm cancellation by lookup, no second booking, reconcile charges and reservations. Separate simulated fault evidence |
| A06 COO | After A04/A05 and official onboarding, verify approved origin, product handling, limits, expiry and pilot authorization | One authorized live pilot with tracking and final cost. Suspend on uncertainty |
| A07 Finance | Retry invoice after simulated notification loss | One stable invoice number, correct amounts and recipient, separate delivery record |
| A08 Warehouse | Two sessions compete for last unit. Include earlier expired and quarantined lots | One winner, eligible earliest expiry, no negative balance, release once on cancellation |
| A09 Fulfillment | Hold unpaid, unready and unpacked cases. Race recall against worker dispatch | Only eligible packed order sent once. Ambiguous POST held for lookup and budget reconciliation |
| A10 Support | Use an authorized device to ask for an approved fact and order status | Verify identity before private data, correct approved answer and one sender |
| A11 Support | Request a person, send another message, then request documented return to automation | Human owns conversation, bot silent until audited reentry. Safety escalation still works |
| A12 CTO | In a scoped test workbook, exercise allowed and revoked identities and transient throttling | No unauthorized mutation, bounded retry and audit evidence. Confirm separately on approved workbook |
| A13 Sales | Map existing Pipeline headers, shadow a single row, retry an old version, interrupt sync | Conflict visible, one authoritative row after catch-up, checkout continues during outage |
| A14 Product | Reconcile database, approved catalog and workbook by variant and unit | Unique SKU and channel mapping, signed-off weight, handling and approved claims. Hold unknown products |
| A15 CRM | Repeat an authorized interaction and withdraw marketing consent | One verified identity, preserved source, no later promotional send. Escalate ambiguous matches |
| A16 CFO | Match gross, discounts, fees, refunds, delivery and settlement to provider statement and bank | Balanced journals and no unexplained difference. Hold missing statements |
| A17 CEO and CFO | Recompute a day by channel from accepted transactions | Report agrees, stale and unavailable values labelled, opening balances reviewed before formal statements |
| A18 Reviewer | Inspect full diff, regression, threat cases and migration rollback | Independent decision for exact head with all blocking findings resolved |
| A19 Engineering | Run full suites and inspect the trusted CI run and attempt | Distinct quality, persistence, security, browser and containers passed. Investigate skips or mixed attempts |
| A20 CTO | Compare approved artifact digests, runtime versions, traffic routing and smoke results | Every deployed component mapped to authorized source. Stop on drift |
| A21 Infrastructure | Restore encrypted backup plus required WAL to isolation with outbound sends disabled | Verify sentinel order, ledger consistency, measured recovery time and data gap against 60 min and 5 min objectives |
| A22 On-call | Trigger a safe staging failure, page responsible operator, roll back and replay safely | Alert receipt, prior versions restored, backlog drained once and business totals unchanged |

## Trace a stalled order

A customer says they paid but no courier appears. Ask for the order reference through the approved support channel. Verify identity. Never request a payment secret or post a screenshot to a public issue.

1. Compare the [domain records](06-domain-api-events.md) with authenticated provider status. If pending, inspect payment.reconcile and the webhook inbox. Finance handles conflicting amounts. Never force a paid cell in Sheets.
2. Check invoice identity, reservation, batch release, production readiness and packing. A paid Ppang pre-order can legitimately await production. Tell the customer the approved ready date.
3. Inspect shipment.dispatch, send marker, remote reference and [tracking](../../apps/api/tests/shipment-tracking.test.mjs). If the response was lost, hold manual and automated rebooking until provider lookup resolves the original attempt.
4. If tracking exists, inspect shipment.notifications and support ownership. If only Sheets lags, check operations.outbox and projection version. Repair the affected projection without replaying commerce.
5. Record sanitized timing, owner and next check. Close only after the customer-facing status and authoritative records agree.

## Release decision and incident recovery

Follow the [release handbook](10-engineering-release.md) and [incident controls](08-security-reliability.md). Verify the exact main push run independently. The count-only publication issue in [13](13-recovery-baseline.md) remains a stop condition. Recheck protected environment approval, immutable image digests, edge deployment versions, migrations and previous known-good versions before a canary. Record API, worker, bot, storefront and staff surface separately. Publication, deployment, channel activation and permission to spend require their own applicable evidence.

On duplicate effects, unauthorized state, missing telemetry or an incompatible schema, stop expansion. Use the authorized hold for the affected operation, preserve inbox and in-flight identifiers, and notify on-call. Restore compatible known-good artifacts under the existing release process. Avoid destructive schema reversal. Reconcile outstanding remote requests and ledger entries before resuming. Verify health, readiness, smoke and operational totals again.

### Receipt example

Synthetic example only. Store production identifiers and raw traces in restricted evidence storage. Link redacted receipts from the existing backlog.

~~~yaml
gate: A05
environment: sandbox
source_sha: UNKNOWN
artifact_digest: UNKNOWN
classification: provider-lifecycle
case: cancellation-after-timeout
expected: one booking and confirmed cancellation
observed: UNKNOWN
timestamp_utc: UNKNOWN
evidence: UNKNOWN
owner: logistics
reviewer: UNKNOWN
status: BLOCKED_EXTERNAL
missing: authorized sandbox account and distinct cancellation receipt
next: reconcile the original reference before any retry
~~~

For provider changes, recheck the official source version and account permissions. Update the adapter, fixtures, operator procedure and acceptance links together. When a contract is unclear, ask the account owner for the relevant redacted console setting or provider response and keep that capability unverified.
