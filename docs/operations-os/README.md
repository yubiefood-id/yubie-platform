# Yubie Operations OS — documentation portal

Version 1.0 | December 2026 | CTO / engineering owner

## Introduction

YOS is the integrated commerce and operations system of Yubie. Its purpose is to make core commerce reliable, automate routine administration and unify product, sales, inventory, fulfillment, customer and finance data. It is not a payment processor, medical platform, or enterprise ERP. PostgreSQL is the transactional source of truth; Google Sheets is the target everyday staff interface. Website, WhatsApp, offline and, later, official marketplace integrations share one commerce core.

Expected benefits: fewer manual copies, clearer responsibility, lower duplicate transaction risk, faster exception resolution and reliable reports. Measure actual benefits before claiming savings.

## Reading map

| Chapter | Description |
|---|---|
| [01 — Business requirements](01-business-requirements.md) | Goals, audiences, use cases and limitations |
| [02 — Current state](02-current-state.md) | Pinned repository baseline, evidence and gaps |
| [03 — Operator handbook](03-operator-handbook.md) | Step-by-step everyday procedures |
| [04 — System architecture](04-architecture.md) | Context, components and migration |
| [05 — Sheets control plane](05-sheets-control-plane.md) | Eight workbooks, schemas, permissions and sync |
| [06 — Domain, API and events](06-domain-api-events.md) | Data, state, contracts and invariants |
| [07 — Integrations](07-integrations.md) | Payment, Maps, delivery, WhatsApp, marketplaces |
| [08 — Security and reliability](08-security-reliability.md) | Threat model, monitoring, recovery |
| [09 — Roadmap and acceptance](09-roadmap-acceptance.md) | Dependencies, backlog, test gates and cost |
| [10 — Engineering and release](10-engineering-release.md) | Setup, verification, T3 and controlled release |
| [11 — Support and reference](11-support-reference.md) | Issues, glossary, FAQ, resources |
| [12 — Documentation governance](12-documentation-governance.md) | Precedence, maintenance and legacy reference |
| [13 — Recovery baseline](13-recovery-baseline.md) | Pinned state, conflicting branches and evidence limits |
| [14 — Provider contracts](14-provider-contracts.md) | Official sources, account gaps and adapter discrepancies |
| [15 — Execution and acceptance](15-execution-and-acceptance.md) | Repeatable tests, operator decisions and receipts |
| [16 — CTO loop](16-cto-loop.md) | Engineering Orchestrator: Wake procedure, limits, drills and kill line (pilot, 28 Dec 2026 to 2 Jan 2027) |

Beginners: chapters 01, 03, 11. Intermediate operators: 03, 05, 07. Engineers: 02, 04–10, 12–16.

## Evidence vocabulary

**SOURCE_PRESENT** means code exists, not that it works. **TESTED** specifies exact SHA, environment and test tier (mock, DB, real sandbox). **DEPLOYED** means actual running SHA/digest verified; **ACTIVATED** means external and admission gates confirmed; **ACCEPTED** requires explicit condition and receipt. **PLANNED** is a target, **UNKNOWN** means not verified; **BLOCKED_EXTERNAL/OPERATOR** requires an exact missing requirement. Never conflate states.

Use the latest verified operating procedure for any actual transaction. A planned screen or workbook is not an operational instruction until approved and deployed.
