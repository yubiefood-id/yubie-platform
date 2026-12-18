# Yubie Operations OS

For release decisions, consult the [recovery ledger](docs/operations-os/13-recovery-baseline.md), [provider contracts](docs/operations-os/14-provider-contracts.md) and [acceptance procedures](docs/operations-os/15-execution-and-acceptance.md).

Yubie is an Indonesian food company. Yubie Operations OS (YOS) connects commerce and daily operations to reduce manual work, improve transaction integrity, and support growth without building a heavyweight ERP.

**Business baseline:** December 2026. **Delivery objective:** January 2027, conditional on acceptance and provider authorization. This documentation is not a declaration of live readiness.

Start at the [documentation portal](docs/operations-os/README.md).

| Audience | Reading path |
|---|---|
| Founder, manager | [Business requirements](docs/operations-os/01-business-requirements.md), [Roadmap](docs/operations-os/09-roadmap-acceptance.md) |
| Sales, stock, support, finance | [Operator handbook](docs/operations-os/03-operator-handbook.md), [Sheets](docs/operations-os/05-sheets-control-plane.md) |
| Engineer/reviewer | [Current state](docs/operations-os/02-current-state.md), [Architecture](docs/operations-os/04-architecture.md), [Data and API](docs/operations-os/06-domain-api-events.md) |
| Service owner | [Integrations](docs/operations-os/07-integrations.md), [Security](docs/operations-os/08-security-reliability.md), [Engineering](docs/operations-os/10-engineering-release.md) |
| Anyone | [Troubleshooting, glossary and FAQ](docs/operations-os/11-support-reference.md) |

## Local development

Use Node.js 22 (CI: 22.23.3) and npm 11. In a clean clone:

~~~bash
npm ci
npm run dev
# separate terminal, configured for local development:
npm run dev:api
npm run check
~~~

See the [engineering handbook](docs/operations-os/10-engineering-release.md) for isolated database setup. Read [AGENTS.md](AGENTS.md) and [DESIGN.md](DESIGN.md) before contributing. The [documentation governance policy](docs/operations-os/12-documentation-governance.md) supersedes old strategic plans while preserving technical approvals, historical receipts and runbooks.

No docs, build, or merge authorizes production changes, provider activation or real transactions.
