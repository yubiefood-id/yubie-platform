# Security, reliability and operational recovery

## Trust boundaries

Customer/browser → server proxy → session/ownership → Core. Provider → authenticated webhook → inbox → reconciliation. Named staff → verified Google identity → role and distinct approval → command service. Sheet edit is untrusted input. AI text and provider responses are untrusted data until validated. Engineering agents have scoped repo access, not unconditional production or secrets access.

Existing operations source roles: viewer, operator, qc, fulfillment, finance, admin. Staff role is not founder title; a named person may hold multiple reviewed roles but separation of requester/approver must be retained. Re-check permission on commands and replay. Keep customer/session and staff credentials separate; MFA where available.

| Threat | Mitigation / verification |
|---|---|
| Spoofed provider callback | Provider-specific authentication/signature verification; constant-time compare where applicable, durable inbox, authoritative lookup; forged/duplicate/out-of-order test |
| Price tampering / cross-account order access | Server-side pricing and session/ownership; opaque public token/projection; cross-user tests |
| Double charge, duplicate courier / race | Stable idempotency, unique constraints, atomic locks/leases and send-time blockers; ambiguous-result reconcile; concurrency/replay test |
| Oversell, expired lot or unsafe release | Eligible FEFO, transaction lock and reservation, expiry/recall/hold/QC and verified count; concurrency and negative state tests |
| Unauthorized refund/price/stock change | Role, distinct approval, version, policy limits, immutable receipt/audit; negative role and revoked access tests |
| Sheets/CSV formula injection and actor spoof | Validated payloads, safe text encoding, scoped identities and projections; stale/duplicate and formula tests |
| PII leak / prompt injection | Minimize/redact logs and projections, scoped access, retention/consent; safe bot tools and approved knowledge, no text as commands |
| Secret/dependency compromise | Secret store, environment separation, rotation, scan history/lock/images, least privilege; no private keys in Git or Sheets |
| Provider outage/job poison | Bounded retries/backoff, durable queue, DLQ and operator case; no live provider create replay on unknown outcome |
| Release/backup tampering | Protected CI + immutable artifact/SHA and owner authorizations; encrypted offsite backups and independent isolated restore |

No PII or secret values in public issue/PR/docs, trace logs or spreadsheet diagnostics. Store evidence in approved restricted storage; public report has redacted ID/checksum/reference only. Define purpose-specific retention, deletion and access reviews with business owner; not a legal compliance certification.

## Reliability objectives (targets, not SLA)

| Metric | Objective / measurement |
|---|---|
| Storefront availability | 99.9% monthly, meaningful synthetic probes |
| Core API p95 | <500ms excluding external latency; record end-to-end separately |
| Sheets sync p95 | <60s from commit to visible projection, instrument watermark |
| Duplicate payment/booking | 0; reconcile provider identities |
| Unauthorized state transitions | 0; audit and negative tests |
| Sensitive transaction audited | 100%; verify state change ↔ receipt/audit |
| RTO | ≤60 min restore objective |
| RPO | ≤5 min design objective; prove PITR/WAL feasibility |

Track API status/latency, DB readiness/connections, queue age/retry/DLQ, webhook failures, reconciliation backlog, booking ambiguity, inventory mismatch, sheet lag, provider usage/cost, backup age and restore evidence. Evaluate resource/disk capacity and SLO feasibility on existing VPS before promising. Prefer cheap monitoring and encrypted offsite backup, regular isolated restore.

## Incident triage

1. Identify environment, observed UTC timestamp, redacted correlation ID, exact SHA/digest, affected orders/components and whether real funds or safety risk exists. Assign incident owner, do not copy raw logs publicly.
2. For payment/shipping ambiguity, stop new affected admission/dispatch using **existing authorized** controls while preserving inbound callbacks and reconciliation. Do not switch provider or repeat remote creates. For customer safety hold relevant lots, escalate and suppress misleading bot replies.
3. Inspect health/readiness, queue/inbox/outbox, provider status and recent release evidence; isolate root cause. For Sheets outage keep Core operating, pause projections if schema/permission invalid.
4. Choose reviewed mitigation/rollback; confirm prior compatible manifest and database state. Never destroy production data to test restore. Record authorization and evidence, not invented certainty.
5. Verify exact runtime, smoke and state invariants, reconcile backlog, notify responsible owner, reopen only per authorization. Postmortem: timeline, root cause, customer impact, corrective tests, owner and next review.

## Backup and restore

Maintain encrypted offsite database backup; preference base backups + WAL archive/PITR when feasible. Include durable inbox/outbox, conversation/identity/ledger and migration state. Separate provider/support datastore recovery as applicable. Monitor last successful backup, encryption/key access, storage, integrity, retention. Isolated restore drill: choose known backup and target; verify checksum, restore in nonproduction, run schema/constraint and sampled financial/stock/reconciliation checks, measure RTO/RPO and report. Rehearse recovery of worker cursors, prevent external messages/payments/shipments from restored environment. Production restoration and release require documented authority.

Existing [release/rollback procedure](../operations/RELEASE_AND_ROLLBACK.md), [production runbooks](../production/runbooks/) and [controlled release](../production/2026-10-26/CONTROLLED_RELEASE.md) remain operative within current approvals. Never weaken a blocker to fit a date.
