# Canonical roadmap and acceptance

Target: January 2027 minimum viable operations, not a promise. Start with evidence; avoid duplicated missions and feature work while critical commerce is unproven.

## Dependency graph

~~~mermaid
flowchart LR
  R[Recover mission and exact live evidence] --> C[Catalog + identity + stock rules]
  R --> M[Maps]
  C --> Q[Validated quotes and reservation]
  M --> Q
  Q --> P[iPaymu checkout and verification]
  P --> I[Invoice and finance capture]
  P --> F[Production and packing ready]
  F --> B[Biteship booking and tracking]
  C --> S[Sheets command/projection]
  C --> W[WhatsApp recovery and handoff]
  P --> W
  B --> W
  I --> E[Minimum ERP/reporting]
  S --> E
  B --> E
  E --> O[Marketplace expansion]
~~~

| ID / priority | Work package / accountable role | Acceptance and dependency |
|---|---|---|
| REC-01 P0 | CTO recover existing mission, reviewers, local Git/branch evidence, PRs and runtime | Exact terminal approvals and receipts; preserve recovery branches; no duplicate dispatch |
| CORE-01 P0 | Product/COO reconcile SKU/variants, lots, QC, policy | Verified offers, quantities, profiles, no unsupported publication |
| COM-01 P0 | CTO Maps and saved-address workflow | Real address search/pin/manual fallback/coverage, delayed prefill |
| COM-02 P0 | CTO/CFO iPaymu and checkout | Verified real sandbox, stable amounts and dedup/reconciliation, authorized admission |
| COM-03 P0 | COO/CTO Biteship | Two genuine sandbox lifecycles, signed reconciliation and atomic send blockers, pilot authorization |
| COM-04 P0 | CTO/CFO invoice and minimum financial capture | Idempotent invoice/receipt, balanced events, settlement exceptions |
| OPS-01 P0 | CTO/COO shared inventory and ready/pick/pack | Verified eligibility and concurrency, no held/expired stock |
| WA-01 P0 | CTO/CS recover WhatsApp | Official channel, approved catalog/draft/status, real handoff and one sender; Zammad evaluation |
| SHEET-01 P0 | CTO/Sales audit existing pipeline/gateway | Canonical schemas, verified identity, read shadow, command/replay/lag and role tests |
| ERP-01 P1 | Product/COO/Sales unified product, inventory, sales, CRM, fulfillment | Canonical IDs, reports, accepted operator workflow |
| ERP-02 P1 | CFO/COO finance, executive, purchasing, production | Reconciled journal/reports, simple supplier/work orders |
| CH-01 P2 | CTO/Sales official seller onboarding may run administratively in parallel | Official scope/contracts and import fallback, common stock/settlement |
| CH-02 P2 | CTO integrate one approved marketplace at a time | No duplication, fees, buffer and channel reconciliation |
| ADV-01 P3 | Defer advanced MRP, forecasting and AI agents | Revisit only with operational evidence |

Dependencies, not arbitrary deadlines. Proposed sequence: evidence and policy → P0 implementation and independent regression → real sandbox → controlled pilot → acceptance → P1 operational reports and P2 onboarding. Parallelize only disjoint ownership and migrations; update this backlog rather than launch competing missions.

## Minimum production acceptance (22 gates)

All below start **UNKNOWN / requires current exact evidence** for this documentation baseline unless independently refreshed. Mark PASS only with timestamp, environment, exact SHA/digest, test class, owner, receipt and remaining exceptions. Historical source tests never satisfy real provider or deployed gates.

| ID | Gate | Evidence required |
|---|---|---|
| A01 | Website checkout end-to-end | Real approved customer workflow and state reconciliation |
| A02 | Maps confirmation | Search/pin, validated address and supported fallback |
| A03 | iPaymu verification | Authenticated provider success/lookup, correct totals |
| A04 | Biteship sandbox A | Genuine delivered lifecycle |
| A05 | Biteship sandbox B | Genuine cancellation + resilience/duplicate prevention |
| A06 | Production Biteship booking & tracking | Approved scoped pilot and real tracking evidence |
| A07 | Auto invoice | Correct state, identical retry receipt |
| A08 | Inventory | Atomic reservation/allocation/FEFO and concurrency |
| A09 | Automatic ready-only booking | No double POST, holds/quota/send-time evidence |
| A10 | Production WhatsApp bot | Approved channel real-device flow |
| A11 | Human handoff | Human ownership and bot suppression/handoff |
| A12 | Google Sheets API | Authenticated integration, scoped live workbook |
| A13 | Sales Pipeline | Existing workbook reconciled, command/projection sync |
| A14 | Product Master/SKU | Approved facts, unique mappings and actual availability |
| A15 | CRM | Verified identity dedup, consent, channel/source |
| A16 | Finance/settlement | Authoritative amounts/fees, balanced and reconciled |
| A17 | Management reporting | Actual metrics, unknown explicit, CFO/owner review |
| A18 | Independent review | Codex or authorized independent reviewer, exact SHA |
| A19 | Critical regression | Unit, PG, contract, browser, migration/security and acceptance tiers |
| A20 | Production SHA | Immutable reviewed artifact deployed, health + smoke receipt |
| A21 | Backup/restore | Isolated measured restore drill with evidence |
| A22 | Monitoring/rollback | Alert, incident drill and validated recovery path |

Test positive/negative authorization, money mismatch/duplicates, timeout+late callback, webhook replay/reordering, inventory concurrency, expired lots, ready/dispatch race, delivery cancellation, refund/settlement, Sheets quota/outage/conflict, real WhatsApp handoff, migration fresh/upgrade, backup restore. Unit/mock/DB/real sandbox/all live receipts are explicitly distinguished. Gates that genuinely require owner action remain blocked with exact requirement; pursue independent work.

## Cost and capacity

Planning baseline from discovery: AI development subscription USD 200/quarter (≈66.67/month); VPS USD 10/month, total ≈USD 76.67/month, USD 230/quarter, USD 920/year. At illustrative IDR 16,500/USD ≈ IDR 1,265,000/month and ≈IDR 422/order at 3,000/month. Not current exchange rate or invoice. External Maps, WhatsApp/production inference, payment/marketplace transaction fees, shipping, monitoring and encrypted backup extra; unknown not zero. Development AI subscription does not confer production API rights. CTO monitor quotas, costs per operation, cap optional AI, alert at approved limits; test resource/backup feasibility and scale incrementally.
