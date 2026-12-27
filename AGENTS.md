# Current engineering baseline and binding controls

For release decisions, consult the [recovery ledger](docs/operations-os/13-recovery-baseline.md), [provider contracts](docs/operations-os/14-provider-contracts.md) and [acceptance procedures](docs/operations-os/15-execution-and-acceptance.md).

Read the [Yubie Operations OS portal](docs/operations-os/README.md), [canonical backlog](docs/operations-os/09-roadmap-acceptance.md) and [engineering/release handbook](docs/operations-os/10-engineering-release.md) first. The December 2026 business baseline replaces older strategic milestone order, marketplace-first assumptions and the target daily admin interface. The existing product-truth, security, identity, provider, approval, release, deterministic assistant and human-handoff controls below remain binding. Do not interpret a target, source test or historical deployment receipt as live activation; recover existing missions and permissions before launching work. The four source-offered families are not the complete intended product portfolio; Fit and Active require verified product publication. Zammad remains designated support authority until approved verified replacement. No change of provider or admission is authorized here.

---

# Engineering Operating Guide

This file is binding guidance for coding agents and human contributors.


## Agent quick start

1. Read [SOUL.md](SOUL.md) for mission and [INSTRUCTION.md](INSTRUCTION.md) for the delivery loop.
2. Follow **this AGENTS.md** for binding engineering and safety rules; use accepted ADRs for decisions and code/tests for actual behavior.
3. Check product truth before touching customer-facing copy, catalog, payment, support, or fulfillment. Research proposals are not commercial approvals.
4. Keep diffs small; open a PR; preserve the five required CI gates before merging to `main`.


## 1. Product truth

Yubie is an Indonesian food brand and food-tech startup. It is **not** a medical product or supplement platform.

Do not publish or infer:

- unverified nutrition values;
- unapproved "high fiber", antioxidant, glycemic, satiety or meal-replacement claims;
- weight-loss, obesity-prevention, disease-prevention or therapeutic claims;
- certification/halal/BPOM/P-IRT/SNI status that is not verified for the exact product/entity/channel;
- allergen, shelf-life, storage, preparation or safety statements that have not been approved for the exact specification.

The R&D proposal is evidence of development intent and testing plans. It is not itself a commercial label approval.

The October 2026 commercial brief makes four families available: Yubie Flour, Shake, Ppang, and Mie, only in the exact variants and prices recorded in `packages/domain/src/product-discovery.ts`. This availability does not approve any nutrition, health, certification, allergen, or medical claim.

## 2. Current commerce model

Production first-party D2C uses iPaymu hosted Redirect Payment under ADR-013. New payment admission stays disabled until the independent activation gates pass; approved marketplaces remain a rollback channel.

- Public purchase CTAs route to approved marketplace listings.
- WhatsApp is used for questions, assisted B2C and B2B.
- Direct commerce follows ADR-013. Xendit remains implemented but inactive; there is no automatic PSP failover. Disabling new admission must preserve the configured PSP, callbacks and reconciliation for in-flight payments.
- Do not connect production payment credentials to the current preview checkout.
- Do not scrape Shopee, Tokopedia, TikTok Shop or Seller Center. Use approved APIs, webhooks, official exports or explicit operator imports.

## 3. Conversation architecture

- Self-hosted Zammad owns conversation/inbox operations (ADR-009; production authority). Chatwoot remains available only as the migration-window rollback path.
- Yubie owns bot policy, product knowledge approval, tool allowlist, handoff logic, B2B qualification and integration audit.
- Routine B2C remains in Zammad.
- Qualified B2B/partnership opportunities may be projected to CRM.
- The LLM is never the source of truth for product facts, health claims, marketplace price/stock, certification or order state.
- Complaint, food-safety, uncertain-health, explicit-human and sensitive negotiation intents support immediate human handoff.

## 4. Architecture rules

- `apps/web` owns presentation/navigation and thin route adapters.
- `apps/api` owns public HTTP/webhook boundaries.
- `apps/worker` owns durable asynchronous work when introduced.
- Business language and invariants live in `packages/domain`.
- Use cases and provider-neutral ports live in `packages/application`.
- PostgreSQL implementation belongs in `packages/persistence`.
- Provider-specific APIs/SDKs stay inside `packages/integrations`.
- Assistant policy/retrieval/tool contracts stay inside `packages/assistant`.
- Request validation belongs in `packages/validation`.
- React/client state never becomes authority for listing destination, product truth, consent or CRM qualification.
- External provider objects/enums do not leak into domain or UI code.

## 5. Reliability rules

For a durable local business change:

~~~text
business state + audit + outbox
COMMIT
~~~

then deliver to failure-prone providers asynchronously.

Inbound provider events use:

~~~text
verify -> durable inbox -> acknowledge -> async process -> reconcile
~~~

Every create-like remote write requires a stable idempotency identity or a reconciliation path before retry.

## 6. Security/privacy

- Never commit credentials, personal chat exports or real customer data.
- No production secrets in browser bundles.
- Marketplace redirect destinations are server-owned allowlisted records; never accept arbitrary redirect URLs.
- Redact auth headers, tokens, phone numbers, email bodies, addresses and free-text conversations from diagnostic logs.
- Analytics receives structured events, not raw WhatsApp content.
- Production operator access uses named accounts, MFA where supported and least privilege.

## 7. Change gate

Before review:

~~~bash
npm ci
npm run check
~~~

As phases land, the quality gate expands to database bootstrap/upgrade, provider contract tests, assistant evaluations, accessibility smoke tests, container/image scans and production artifact checks.

Changes touching product claims, food-safety workflows, privacy/retention, marketplace integrations, chat automation, CRM automation, production infrastructure or database migrations require explicit review notes and rollback behavior.

## 8. Engineering graph (Graphify)

Before launching broad repository audit subagents, query the Yubie Graphify engineering graph first:

~~~bash
npm run graph:context
~~~

The graph combines offline AST indexing (`graphify-out/graph.json`) with Cursor-native semantic extraction for P0/P1 docs (ADRs, runbooks, architecture). Merged queries use `graphify-out/engineering-graph.json` when present. No external LLM API keys are required — semantic indexing uses the logged-in Cursor CLI (`agent --print --mode ask`).

Use `npm run graph:query` for contracts, infrastructure, boundaries, database, security, tests, and documentation views. Spawn audit subagents only when `npm run graph:doctor` reports staleness, graph queries lack evidence, or impact v2 flags potentially stale docs. Do not auto-launch seven parallel full-repo audits. See [docs/development/GRAPHIFY_WORKFLOW.md](docs/development/GRAPHIFY_WORKFLOW.md).

## Learned User Preferences

- Do not edit attached plan files during implementation; implement from them as specified.
- Use plan to-dos as created; do not recreate them; mark in_progress and complete all before stopping.
- Execute milestone work in order; do not skip ahead to later phases while an earlier milestone is still open.
- Run read-only codebase or doc audits before large implementation or release-candidate work.
- Verify execution docs and acceptance claims against code evidence; flag aspirational or overstated claims.
- Prefer minimal, focused diffs scoped to the current milestone rather than broad rewrites.
- Mark live Zammad/WhatsApp staging acceptance axes BLOCKED_EXTERNAL when credentials are unavailable; do not fabricate pass verdicts.

## Learned Workspace Facts

- Milestones progress M0 → M1 → M2-SH → M3-PROD → M4-Z → M4.5-RC → M5-D for marketplace, assistant, support cutover, and deterministic concierge.
- Production support authority is self-hosted Zammad (ADR-009); Chatwoot remains for migration rollback only.
- Support provider is selected via `SUPPORT_PROVIDER` (falls back to `CHAT_PROVIDER`); implementations live in `packages/integrations`.
- `SupportConversationProvider` port in `packages/application` abstracts Zammad and Chatwoot; `packages/assistant` has no provider imports.
- Worker outbound paths use `support.reply` and `support.reconcile` queues (Chatwoot queue names temporarily aliased).
- Migration `0004_m4_zammad_provider.sql` adds provider columns; legacy `chatwoot_*` columns retained until post-cutover cleanup.
- Zammad stack is pinned in `infrastructure/zammad/zammad.lock.json` (image `ghcr.io/zammad/zammad:7.1.3-0014`).
- Graphify incremental workflow (`npm run graph:context`) lets agents query an architectural code graph instead of repeated manual audits.
- `BOT_ENGINE` defaults to `deterministic` (ADR-011); production hot path uses `deterministic-v1` FSM with zero LLM invocation.
- Migration `0005_m5_deterministic_concierge.sql` adds `conversation_flow_state` tables separate from human-control session state.
- Live Zammad/WhatsApp staging validation remains BLOCKED_EXTERNAL until real staging credentials are provisioned.

## 9. WhatsApp tri-mode documentation and agent workflow (2026-11-10)

The approved operational authority remains **Zammad** (ADR-009), and **BOT_ENGINE=deterministic** remains the default. The proposed WhatsApp expansion is documented in:

- [docs/production/whatsapp/README.md](docs/production/whatsapp/README.md) — start here.
- [docs/production/whatsapp/GOAL_PLAN.md](docs/production/whatsapp/GOAL_PLAN.md) — implementation phases and gates.
- [docs/production/whatsapp/AGENT_EXECUTION_PROMPT.md](docs/production/whatsapp/AGENT_EXECUTION_PROMPT.md) — executable *instructions* for a future authorized coding-agent task.
- [docs/production/whatsapp/ARCHITECTURE_AND_CONTRACTS.md](docs/production/whatsapp/ARCHITECTURE_AND_CONTRACTS.md) — proposed mode, quota and transport boundaries.
- [docs/production/whatsapp/EVALUATION_AND_RELEASE_GATES.md](docs/production/whatsapp/EVALUATION_AND_RELEASE_GATES.md) — real provider tests and release evidence.
- [docs/production/whatsapp/OPERATIONS_DAILY_SOP.md](docs/production/whatsapp/OPERATIONS_DAILY_SOP.md) — day-to-day CS and sales workflow.
- [docs/production/whatsapp/ONBOARDING_AND_EMERGENCY_RUNBOOK.md](docs/production/whatsapp/ONBOARDING_AND_EMERGENCY_RUNBOOK.md) — operator onboarding and emergency shutdown.
- [ADR-015](docs/production/ADR-015_WHATSAPP_TRI_MODE_AND_CHANNEL_AUTHORITY.md) is **PROPOSED, not accepted**; it does not overwrite ADR-009/010/011.

**Mandatory future implementation rules:** (1) preserve deterministic zero-token normal route; (2) add bounded AI only after explicit per-conversation opt-in, with atomic server-side budget reservation and deterministic fallback; (3) Customer Service requests create priority Zammad human-owned tickets, with bot send suppression until audited reentry; (4) food-safety triage outranks everything, including when customer automation is OFF; (5) use Zammad as the sole ticket/support sender, never simultaneous Zammad and BSP/Chatwoot responses; (6) staff replying through the same customer-visible WhatsApp number in Zammad does not establish WhatsApp Business *mobile-app* Coexistence; (7) real Cloud API/BSP staging acceptance, owner approval and a controlled release are mandatory before production activation; (8) B2B outbound requires scoped consent, approved template, human authorization and independent transport; (9) no inferred claim, no raw chat/PII in logs, no access to production secrets in agent context.

**Agent daily workflow:** query Graphify and current SHA; review priority backlog and blockers; select only the next authorized WA-00→WA-07 milestone; implement minimal diff on branch; run npm ci, npm run check and scoped tests; record exact evidence, BLOCKED_EXTERNAL gaps and rollback; raise PR and wait for reviewer/CI gates; never self-authorize production bot activation or phone migration. The new Markdown files are **planning artifacts**: do not claim live WhatsApp, active model spend limits, or functional priority routing until code and real-device acceptance exist.
