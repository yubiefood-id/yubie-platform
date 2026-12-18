# System architecture

## Target context and components

Retain modular TypeScript/Node.js monorepo, Next.js/React, PostgreSQL, pg-boss durable worker, Zod, Docker Compose, existing edge/VPS. No new independently authoritative ERP, microservice sprawl, or Kubernetes. Engineering plane is separate from transaction path; its availability must not determine customer checkout.

~~~mermaid
flowchart TB
  C[Web / WhatsApp / Offline / Marketplaces] --> G[Authenticated API and channel adapters]
  O[Staff Google Sheets] --> S[Verified identity and command gateway]
  S --> G
  G --> A[Shared commerce and operations services]
  A --> D[(PostgreSQL: state, inbox, audit, outbox)]
  D --> W[Durable workers]
  W --> P[iPaymu / Biteship / WhatsApp / Marketplace]
  G --> M[Google Maps]
  P --> G
  W --> R[Role-scoped Sheets projections]
  R --> O
  E[T3 / GitHub / CI] -. approved releases .-> G
~~~

| Layer | Responsibility | Boundary |
|---|---|---|
| Web | Presentation, account/checkout session, thin API proxy | No client authority on totals, payment, inventory |
| API | Auth, validation, route/webhook boundaries | No unverified provider event/state |
| Domain/application | Catalog, order, price, stock, payment, shipment, invoice, CRM, finance use cases | Provider-neutral ports; no UI or provider enum leakage |
| Persistence | ACID transactions, constraints, migrations, inbox/outbox, receipts | No unvalidated Sheets writes |
| Workers | Durable event processing, retry, reconciliation/projections | No repeat create when outcome unknown |
| Bot | Approved product knowledge, deterministic routine, bounded optional AI, human handoff | No independent money/stock or sender authority |
| Sheets gateway (planned) | Role-based validated commands, projections, sync | Not transaction database or business rules in formulas |
| Private admin | Existing sensitive operations and technical exception recovery | Retire routine functions only after parity |
| T3 / GitHub | Development, review, CI and approved artifact releases | No runtime or release authorization dependency |

## Commerce critical path

~~~mermaid
sequenceDiagram
  actor Customer
  participant Core
  participant DB
  participant Pay as iPaymu
  participant Worker
  participant Ship as Biteship
  Customer->>Core: Select goods and confirm address
  Core->>Ship: Request eligible rates
  Core->>DB: Store quote and immutable pricing policy
  Customer->>Core: Submit checkout once
  Core->>DB: Draft, reserve stock, persist payment intent
  Core->>Pay: Create hosted session
  Pay-->>Customer: Hosted payment
  Pay->>Core: Authenticated callback
  Core->>DB: Durable inbox
  Worker->>Pay: Authoritative lookup
  Worker->>DB: Payment transition, audit, invoice intent, outbox
  Note over Worker,DB: Production and packing prove readiness
  Worker->>Ship: One eligible booking
  Ship->>Core: Provider tracking webhook
  Worker->>DB: Shipment events and projections
~~~

Customer confirmation is not proof of payment; booked != picked. Unknown remote outcomes reconcile by stable identity before any retry. Sheets outage must not block checkout. Payment and shipping are independently gated through Core.

## Incremental migration

1. Recover current evidence/branches, compare source to live immutable deployment. Keep working code and approved fallback.
2. Prove direct payments/location, inventory reservation and delivery quotes. Separately prove packed-to-tracking.
3. Audit Sales Pipeline; implement Sheets read projections in shadow, compare versions/counts and report freshness. Introduce validated narrow writes after role tests.
4. Recover official WhatsApp transport/handoff. Keep designated Zammad authority until an equivalent simpler replacement is proven, including export/migration and rollback. No dual sender or payment/ship authority.
5. Expand product master, finance/CRM, approved marketplace imports then APIs subject to access. Additive migrations, compatible readers, flag/canary, observation, backfill checks and rollback.

Existing technical rules and ADRs remain binding until explicitly superseded by reviewed decision and tested migration. [Current source](02-current-state.md) and [roadmap](09-roadmap-acceptance.md) distinguish target from delivered.
