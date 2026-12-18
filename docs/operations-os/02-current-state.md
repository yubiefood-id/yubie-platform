# Repository baseline and gap analysis

Source baseline: [99968476649b81fc0d33624d3cd7e5c6eb70b011](https://github.com/yubiefood-id/yubie-platform/commit/99968476649b81fc0d33624d3cd7e5c6eb70b011), merge of [PR #118](https://github.com/yubiefood-id/yubie-platform/pull/118). GitHub confirmed main and five successful required checks (quality, persistence, security, browser, containers); RC publication was waiting at observation. No live provider, production SHA, real-device or workbook acceptance was independently exercised in this documentation audit. A merge is not a production deployment.

## As-built repository

| Component | Evidence and role |
|---|---|
| [apps/web](../../apps/web) | Next.js storefront, checkout, address and status routes |
| [API](../../apps/api/src/index.ts) | Fetch-oriented protected routes, health/readiness, checkout/catalog/rates, provider webhooks |
| [worker](../../apps/worker/src) | Durable payment/shipment reconciliation/dispatch, assistant/delivery, operations outbox, B2B email retry |
| [bot](../../apps/bot), [assistant](../../packages/assistant) | Deterministic concierge and support |
| [admin](../../apps/admin) | Private operational controls, staff roles, approvals |
| [domain](../../packages/domain), [application](../../packages/application), [validation](../../packages/validation) | Business invariants/use cases/ports/Zod |
| [persistence](../../packages/persistence/migrations) | Source SQL 0001–0028 includes identity, lots, operations, shipping and hardening; runtime schema not checked |
| [integrations](../../packages/integrations/src) | iPaymu/Xendit, Biteship, Google Maps/identity, support provider adapters |
| [workbook intake](../../scripts/operations/workbook_intake.py) | Offline XLSX preparation and validation, not Google Sheets API sync |
| [product discovery](../../packages/domain/src/product-discovery.ts) | Four source-offered product families with exact SKU variants; no Fit/Active publication assumed |
| [infrastructure](../../infrastructure), [Actions](../../.github/workflows) | Compose, CI, sandbox probes and controlled release |

## Gap register

| Area | Source/evidence | Remaining verification or delivery |
|---|---|---|
| Checkout | Source and CI | Verify exact running SHA, admission, end-to-end acceptance |
| Maps | Adapter, location routes, browser fixtures | Real search/pin/reverse geocode, trust restrictions, saved-address prefill |
| iPaymu | Existing hosted adapter, verification, webhook and reconcile | Real merchant/account prerequisites, positive callback/lookup, settlement and pilot |
| Biteship | Schema, rate/dispatch/notification workers, hardening | Re-audit atomic send-marker blockers, late booking reconciliation, ambiguous outcomes; delivered and cancellation/resilience real sandbox pair; activation/pilot |
| Inventory | Lots, approvals, admin intake | Verified catalog, physical counts, QC, readiness and concurrency |
| Invoice/Finance | Order/payment/operations/shipment foundations | Audit invoice coverage; balance/settlement/journal reports, no parallel authority |
| WhatsApp | Zammad/deterministic engine and delivery | Verify official live transport and handoff, Zammad parity/migration before retirement |
| Sheets | Offline intake utility | Audit existing Sales Pipeline and connector; authenticated gateway, projections/commands and reconciliation |
| CRM | Lead capture, consent and B2B email | Canonical dedup, pipeline, attribution, customer history |
| Marketplace | Listing routing | Official scopes/eligibility, contracts, CSV intake then API |
| Deployment | Source CI green | Actual running immutable artifact/digest, production smoke, backup restore |

Historical references: [shipping ledger](../shipping/EVIDENCE_LEDGER.md) documents earlier cancellation sandbox proof and missing delivered proof; [November release receipt](../production/2026-11-02/DEPLOYMENT_RECEIPT.md) logs prior runtime, not current health; [iPaymu acceptance boundaries](../operations/IPAYMU_ACCEPTANCE_BOUNDARIES.md) distinguish genuine provider and mock evidence. Retain original dates and status. Reconcile PRs #116/#117, original mission/reviewer evidence and selected recovery branches before any new engineering mission; do not blindly merge experiments. Retrieve current authorized local evidence without publishing secret data. This document does not certify old blockers resolved.
