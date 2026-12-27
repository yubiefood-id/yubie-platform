# Troubleshooting, glossary, FAQ and resources

## Report an issue

Record environment, UTC time, observed vs expected, redacted canonical ID, action/receipt ID, exact deployment SHA if known, and whether money, shipping or food safety is involved. Contact the responsible role privately for sensitive records; use repository Issues only for sanitized technical problems. If unclear, ask the reporter for a reproducible example, provider/environment and exact error, not their password or raw customer data.

| Symptom | Safe action | Prevention/escalation |
|---|---|---|
| Access denied | Check named approved account and correct workbook/environment; request narrow role | Never use shared login; CTO verifies grants/revocation |
| Sheet stale or pending | Check sync watermark and command receipt; wait or report | Do not repeat new command; CTO reconciles queue/quota |
| Version conflict | Reload current row and compare intended change | No overwrite protected state |
| Product unavailable | Verify approved active SKU, readiness and eligible stock | Product/COO review; do not invent quantity or price |
| Maps unavailable | Confirm network/permission; use approved manual fallback if eligible | CTO checks Maps configuration, provider/quota; don't invent address |
| Payment pending after redirect | Keep pending, check reference through authorized reconciliation | CFO handles provider evidence, no screenshot approval or new charge |
| Duplicate charge suspicion | Freeze affected processing via authorized owner, reconcile provider transactions | No automatic refund/double booking; Finance case |
| Courier quote missing | Verify address, coverage, package and policy | Never offer fabricated/free rates |
| Booking unknown | Keep stable reference; reconcile provider lookup/callback | No repeat POST or manual duplicate dispatch |
| Stock mismatch or expiry | Hold affected SKU/lot, start verified count/QC per established procedure | No fake timestamp, ledger edit or held allocation |
| Bot not responding | Verify supported transport, consent, quotas and ownership; human handoff | No second active sender, no raw chat logs |
| Build/CI failure | Check precise failed job and SHA, reproduce isolated, fix root cause | Do not bypass required status checks |
| Production unhealthy | Escalate CTO incident, preserve in-flight records, verify SHA and approved rollback | See [08](08-security-reliability.md) |

## Glossary

| Term | Definition and example |
|---|---|
| API | Contract between systems; Core requests eligible shipping rates |
| SKU | Unique internal sellable variant identifier; different pack sizes have distinct SKUs |
| FEFO | First expiry, first out among eligible lots; not expired stock |
| Lot/batch | Traceable group of goods with QC and expiry |
| Reservation | Stock held for a specific order, not necessarily dispatched |
| PSP | Payment service provider, e.g. hosted iPaymu |
| Webhook | Provider notification delivered to authenticated endpoint |
| Idempotency | Same operation identity safely returns same result; not duplicate booking |
| Inbox/outbox | Durable incoming events and committed outgoing event intents |
| Reconciliation | Compare authoritative records and resolve differences, e.g. actual settlement |
| RBAC | Role-based access; Finance can view/approve within policy |
| Projection | Read model derived from Core; Sheets is not authoritative |
| DLQ | Dead-letter queue or durable failed-job exception for review |
| RTO/RPO | Time to recover / tolerable data-loss window objective |
| SHA/digest | Immutable identifier of source/artifact; not proof of actual deployment by itself |
| CI/CD | Continuous integration and controlled delivery; tests precede approval |
| Sandbox | Isolated provider test environment; mocks are not genuine provider sandbox |
| AR/AP | Receivables/payables; actual outstanding balances require evidence |
| Goal | One row of the chapter 09 backlog, e.g. COM-03, with its accountable role and acceptance statement. Avoid: work package, mission, task |
| Workstream | The durable lane for one Goal: its state in Beads and at most one active Run. Avoid: stream, session |
| Run | One worker thread with one branch and one PR, started toward one Goal. Avoid: mission, task, slot, generation, session |
| Swarm | Short-lived child agents inside one Run for research, review or tests; never spans Goals. Avoid: crew, fleet |
| Orchestrator | The agent thread woken on a schedule that selects Goals, starts Runs and reports; titled "Yubie CTO" in T3. "CTO" alone means the founder role |
| Wake | One scheduled activation of the Orchestrator: at most one new Run and one status line. Avoid: tick, cron, mission check |
| Candidate | A commit on a branch proposed by a Run for Independent Review; it carries one PR. Avoid: result, deliverable |
| Independent Review | Review of an exact SHA by a reviewer that did not write the change (gate A18): Codex High unless chapter 09 is amended. Avoid: self-review, second look |
| Engineering-closed | Goal state: every implementation task listed on the Goal's Beads epic is merged to main after Independent Review; unlocks engineering in dependent Goals. Avoid: done, accepted |
| Gate | One of the 22 acceptance checks A01–A22 in chapter 09. PASS needs a receipt (timestamp, environment, exact SHA/digest, test class, owner, exceptions) and the owner's signature |
| Blocker | What stops a Run or Gate. EXTERNAL needs owner or provider action and names the exact missing requirement; LOCAL can be fixed by a Run. Avoid: notice |
| Approval | A harness tool-permission prompt; none exist under Full Access. Not the same as Authorization: the business and production gates that stay binding (FAQ 15) |
| Publication grant | The owner's dated permission for the loop to push `cto-loop/*` branches and open pull requests. It never covers a merge, release, deployment or activation. Avoid: authorization, which is the business gate |
| Migration registry | One Beads issue per migration number, allocated by the Orchestrator before a Run writes a migration file. Avoid: provisional number |
| Timer-started Wake | A Wake with no manual-trigger entry in the owner's attention log. Avoid: unattended run |

## FAQ

1. **What is YOS?** The shared operational core for food commerce, not a giant ERP.
2. **Where do I do daily work?** Target Google Sheets workbooks, after onboarding; until then use existing authorized interface.
3. **Can I edit payment status in Sheets?** No. Core derives it from verified provider evidence and authorized Finance workflow.
4. **How do I get access?** Request approved role from owner using your named Google account; CTO provisions through verified identity.
5. **Can I use a screenshot of transfer as paid?** No. Submit evidence and await Finance/provider verification.
6. **Why is a paid order not shipped yet?** Made-to-order/pre-order needs allocation, QC, packing/readiness, eligible delivery and booking gate.
7. **What if a courier booking times out?** Reconcile the original reference; do not send again until outcome proven and authorized.
8. **Can I edit physical stock manually?** Only via verified count/intake and approved adjustment workflow.
9. **Can I list Fit or Active today?** Only after exact SKU, approved product information, pricing and availability are validated; roadmap is not publication permission.
10. **What if Google Sheets is offline?** Core commerce stays independent; use approved fallback, queue projections, reconcile when restored.
11. **Can WhatsApp bot approve a refund or decide stock?** No. It may create a request/draft, but Core and authorized roles decide.
12. **Why not remove Zammad now?** It is existing designated support authority until equivalent handoff, migration and rollback verified.
13. **Can marketplace APIs be used without seller access?** No. Use official onboarding or controlled CSV/manual import temporarily.
14. **Does green CI mean production is live?** No. Release approval, immutable running SHA and real acceptance are separate.
15. **Can an engineering agent bypass approval?** No. Autonomy is scoped; external activation and release gates remain binding.
16. **Who handles corrections?** Product/QC for product/stock, CFO for money, COO for fulfillment, CTO for integrations and releases. Report redacted IDs and exact error.

## Additional resources

- Internal references: [operator handbook](03-operator-handbook.md), [integration guide](07-integrations.md), [technical release guide](10-engineering-release.md), [legacy admin procedure](../operations/ADMIN_OPERATIONS.md), [project Issues](https://github.com/yubiefood-id/yubie-platform/issues).
- Learning resources: [Google Sheets training](https://support.google.com/a/users/answer/9282959), [GitHub Skills](https://skills.github.com/), [PostgreSQL documentation](https://www.postgresql.org/docs/), [Playwright documentation](https://playwright.dev/docs/intro).
- Video tutorial entry points: [Google Workspace YouTube channel](https://www.youtube.com/@GoogleWorkspace), [GitHub YouTube channel](https://www.youtube.com/@GitHub). These are general learning channels, not Yubie-specific verified tutorial videos. Future CTO onboarding recordings should use synthetic data, demonstrate workspace and refresh version; no videos were produced as part of docs.
- Support: private company-approved role owner; [GitHub Community](https://github.com/orgs/community/discussions) for generic GitHub questions, [Google Sheets Help Community](https://support.google.com/docs/community) for Sheets questions. No customer data or secrets in public forums.

Feedback: propose a docs PR with missing workflow, audience, outdated statement, safe example and evidence. Ask targeted questions if information is missing; label unknown instead of inventing actions or screenshots.
