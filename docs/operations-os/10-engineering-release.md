# Engineering and release handbook

## Local setup (isolated only)

Prerequisites: Git, Node 22/npm 11, Docker Compose, suitable local resources. Use separate test database and fake/sandbox provider only. Never use a production env, secret, customer dataset or existing production database. Read [AGENTS.md](../../AGENTS.md), env example shapes in [infrastructure](../../infrastructure), [Graphify workflow](../development/GRAPHIFY_WORKFLOW.md).

~~~bash
git clone https://github.com/yubiefood-id/yubie-platform.git
cd yubie-platform
git switch main
git pull --ff-only
node --version
npm --version
npm ci
npm run dev
~~~

For isolated DB-backed work, inspect local Compose before starting; it uses PostgreSQL 17 and publishes local port 5432. Confirm no collision; never expose to an untrusted network. Set a local DATABASE_URL to the example local database using only test credentials; inspect runtime config shape. Then:

~~~bash
npm run infra:up
npm run db:migrate
npm run db:seed
npm run dev:api
# other terminals when needed
npm run dev:worker
npm run dev:bot
~~~

Do not run db:reset on shared or production databases. Shut down local infra when finished without deleting volumes unless explicitly disposable. Verify exact commands in [package.json](../../package.json). Health endpoints: /healthz and /readyz; a successful readiness response is not proof of provider acceptance.

## Engineering loop

Recover → investigate → diagnose → plan → architect → implement → unit/PG/contract/browser test → independent review → correct → validate → controlled release → production verify → reflect. Before starting, query current SHA, Graphify context if available, mission queue, existing GLM/Codex thread and recovery branches. Recover original approvals/terminal state and reviewer evidence, never duplicate mission or interpret missing results as approval. Use GLM-5.4 Max principal implementation and Codex High independent review where installed/authorized; gstack/pstack subject to installed capabilities. Use deterministic tests; failed checks require root cause. Project scope and mission authorization govern execution; do not request repetitive individual command approval if already within scope, or bypass pending owner gate.

One canonical backlog in [09](09-roadmap-acceptance.md). Per task record owner, dependency, exact branch/worktree, allowed files/migrations, acceptance/test, risk/rollback and evidence. Disjoint parallel work only, coordinate overlapping migration/order/payment domains. Use nonforce Git updates, safe branches and review; no uncontrolled push of dirty files or secrets. Preserve checkpoint/evidence and continue independent work if external blocker. Never assume remote AI/tool access based on subscription.

## Verification steps

~~~bash
npm ci
npm run check
npm run build
npm run test:e2e:install
npm run test:e2e
~~~

Run relevant workspace tests and CI database suites against isolated PostgreSQL, migration fresh/upgrade, release manifest, contract, semantic security/dependency scans, browser and provider sandbox tests. CI requires quality, persistence, security, browser, containers. Workflows have separate approved real probes. No rerunning into false green or using mock test as live proof. Record SHA, exit code/test summary, environment and link. Where no credentials, mark exact untested path BLOCKED_EXTERNAL and do not call it accepted.

## Release

1. Independent review on exact source SHA and mandatory PR/CI gates. Protected main requires all five checks; no force push, disabling rules, or merging stale unreviewed code.
2. Green main may dispatch candidate publication; the existing protected staging approval is required. An approvable bot-dispatched candidate is not production release. Verify manifest SHA/digest, checksums, source/current main and approval window.
3. Use only documented controlled release authority and owner-approved artifact, backup and restore preflight, reviewed schema baseline and runtime provider/admission policy. Do not use mutable worktree or modify permissions to bypass blockers.
4. Roll out compatible migration and backend/worker/web with exact digests as applicable. Preserve in-flight PSP and webhook reconciliation; no release automatically enables payment, shipping or WhatsApp.
5. Verify actual health/readiness, running SHA/digest, schema, jobs, smoke and monitoring; genuine provider pilot only if separately authorized. Record deployment receipt, rollback target, remaining blockers and report to owner.
6. Roll back per approved procedure and compatible schema/manifest if unsafe; keep immutable events/reconciliation. Restore only with explicit authority, no destructively testing production. Observe before reopen.

References: [controlled release](../production/2026-10-26/CONTROLLED_RELEASE.md), [release and rollback](../operations/RELEASE_AND_ROLLBACK.md), [CI](../../.github/workflows/ci.yml), [candidate workflow](../../.github/workflows/release-candidate.yml). Review exact current workflow rather than treating this handbook as permission to run it.

## Verify distinct CI jobs before requesting publication

From a trusted checkout with read-only GitHub CLI access to Actions and repository metadata, supply the full expected main SHA and numeric CI push run ID.

~~~sh
node --test scripts/tests/ci-evidence.test.mjs
node scripts/verify-ci-evidence.mjs "$EXPECTED_SHA" "$CI_RUN_ID"
~~~

Expect a verified run and attempt. Stop on any error. Inspect missing, duplicate or mixed-attempt jobs and require a complete successful run on current main. The helper deliberately rejects incomplete pages over 100 jobs. Retain the run URL and verification timestamp and recheck the main tip at approval. This advisory command cannot enforce the protected workflow, verify artifact contents or grant publication. Keep publication blocked while count-only workflow verification remains unresolved.
