# Documentation governance and legacy index

## Source hierarchy

1. Business direction and priorities: [YOS portal](README.md), chapters 01, 04, 05, 09.
2. Implemented truth: pinned source, exact CI/provider/release receipts and current runtime evidence; chapter 02 identifies audit baseline.
3. Accepted ADRs, current security/release rules, verification and code-linked runbooks remain binding where relevant. Proposed requirements do not authorize changed runtime policies.
4. Old milestone/strategy documents are historical. Read them for provenance and implementation details, not competing backlogs.

The business baseline replaces conflicting marketplace-first, Xendit-first and standalone admin/ERP target plans with direct commerce via iPaymu, Maps and Biteship, WhatsApp-first service and PostgreSQL/Sheets Core. This direction does not activate iPaymu, Biteship or WhatsApp, remove Zammad, authorize new customer transactions, or weaken any accepted technical gate.

## Mapping old documents to current entry points

| Legacy area | Current strategic reference | Retained historical/technical purpose |
|---|---|---|
| Root README, docs/ARCHITECTURE.md, docs/architecture.md | [04](04-architecture.md) | Previous architecture versions in Git |
| docs/DEVELOPMENT_GOALS.md, docs/MASTER_DEVELOPMENT_PROMPT.md, docs/development/README.md | [09](09-roadmap-acceptance.md), [10](10-engineering-release.md) | Former roadmap/phase plans as history |
| docs/api.md | [06](06-domain-api-events.md) | Older contracts in history; actual current code authoritative |
| docs/production/README.md, docs/launch-readiness.md | [08](08-security-reliability.md), [09](09-roadmap-acceptance.md), [10](10-engineering-release.md) | Dated release receipts, technical and provider gates |
| docs/development numbered docs, phases/execution | [02](02-current-state.md), [04](04-architecture.md)–[10](10-engineering-release.md) | As-built diagrams, migration plans, original reviews and receipts; not active planning authority |
| docs/production numbered docs and commerce-v3, fast-track, readiness, yubi-v2, WhatsApp plans | [07](07-integrations.md), [09](09-roadmap-acceptance.md) | Historical architecture, receipts, provider-specific safety requirements |
| docs/operations, docs/shipping, production runbooks/vps/dates | [03](03-operator-handbook.md), [07](07-integrations.md), [08](08-security-reliability.md), [10](10-engineering-release.md) | Actual technical procedures and dated evidence retained, always revalidate |
| .prompt/ recovered prompts | [10](10-engineering-release.md) | Historical instructions only; never start a duplicate mission |
| DESIGN.md and AGENTS.md | Current brand/engineering controls | Keep food truth and security controls; updated precedence for new baseline |

Predecessor source tree is permanently referenced at [PR #118 baseline](https://github.com/yubiefood-id/yubie-platform/tree/99968476649b81fc0d33624d3cd7e5c6eb70b011). Avoid bulk deletion of historical receipts, code-linked docs or rollback commands. Existing legacy files are intentionally retained where they preserve evidence and technical specifics; superseded planning entry points clearly link here. Never treat an old runbook date as a live check.

## Ownership and review

CTO maintains architecture/API/event contracts, schema registry and engineering docs; CEO commercial goals, COO workflows/QC, CFO finance/limits, product stewards product facts. Specific role grants and thresholds require owner confirmation. Each update states scope, source SHA, date, state (as-built/proposed/evidence), reviewed owners and unknowns. Change docs in the same PR as contract changes, verify relative links and examples, no secrets/PII. Review monthly or after mission/release, incident, provider changes or business policy decision. Use stable chapter paths; new chapters link from portal, obsolete docs redirect with preserved history. Public baseline excludes private contact data and raw operational evidence.
