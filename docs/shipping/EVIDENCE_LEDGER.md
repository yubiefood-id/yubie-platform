# Biteship shipping execution — evidence ledger

One line per capability, updated as evidence lands. Never conflate states.
Verdict values: `PENDING`, `IMPLEMENTED`, `TESTED_MOCK`, `TESTED_PG`,
`TESTED_SANDBOX`, `ACTIVATED_PROVIDER`, `DEPLOYED_DISABLED`, `DEPLOYED_LIVE`,
`PILOT_PASSED`, `LIVE_ENABLED`, `BLOCKED_EXTERNAL`, `BLOCKED_OPERATOR`.

## Phase 0 — baseline (2026-11-01)

| Item | Verdict | Evidence |
|---|---|---|
| Repo main audited (checkout/payment/ops/worker/config/migrations) | DONE | `bc661a9`; ADR-014 source observations confirmed in code |
| Live API health read-only | DONE | `GET https://api.yubiefood.com/healthz` → `{"ok":true,"service":"yubie-api","version":"v1","releaseSha":"d8a660db96f2f781ad0c4eb091be10034dea6ad6"}` (2026-11-01) |
| Live readiness read-only | DONE | `/readyz` → `{"ok":true,"details":{"database":"connected","commerceProvider":"ipaymu"}}` |
| Live backend = `d8a660d` (PR #61), NOT `b238900` as older docs implied | CONFIRMED | healthz releaseSha + `git merge-base --is-ancestor` (d8a660d ancestor of main) |
| Backend diff live→main | EMPTY | `git diff d8a660d..HEAD -- apps/api apps/worker apps/bot packages/` = no changes; main adds only web/docs |
| Live storefront | DEPLOYED_LIVE | CF Worker `94b37f4e-…` from `f38455d` (docs/production/2026-10-31/STOREFRONT_DEPLOY_RECEIPT.md) |
| Biteship API payload shapes pinned | DONE | docs/shipping/BITESHIP_API_NOTES.md (official docs, 2026-11-01) |
| Baseline `npm ci && npm run check` on clean main | PASS | exit 0, 2026-11-01 |
| Biteship account + sandbox token | DONE | owner-provided test key 2026-11-02 (env-only, never committed); live rates/booking/cancel proven |
| Biteship sandbox order lifecycle (rates→book→cancel) | TESTED_SANDBOX | 2026-11-02: order 6ae788129a30646864504949 confirmed→cancelled via API; probe workflow added |
| Biteship sandbox Delivered+Cancelled activation pair | PARTIAL/BLOCKED_OPERATOR | Cancelled proven via API; Delivered simulation is a Biteship dashboard action (owner, one click) |
| Biteship sandbox Delivered+Cancelled evidence | BLOCKED_EXTERNAL | needs account (see BITESHIP_API_NOTES.md §Sandbox) |
| Production token + activation + wallet | BLOCKED_EXTERNAL | owner + Biteship activation process |
| Approved pickup origin / SKU weights / Ppang transit policy | BLOCKED_OPERATOR | owner input required |
| Finance/PKP/tax policy record + pilot budget | BLOCKED_OPERATOR | Finance owner approval required |

## Implementation ledger (2026-11-01)

| Capability | Verdict | Evidence |
|---|---|---|
| Domain shipment state machine | IMPLEMENTED + TESTED_MOCK | domain shipping.test 4/4 (PR #65) |
| Migration 0027 shipping schema | IMPLEMENTED + TESTED_PG | schema constraints 5/5 on ephemeral PG (PR #65) |
| Config SHIPPING_EXECUTION_MODE + provider admission | IMPLEMENTED + TESTED_MOCK | config tests 13/13 (PR #65) |
| ShippingProviderPort | IMPLEMENTED + TESTED_MOCK | PR #66 |
| Biteship adapter (rates/orders/tracking/cancel) | IMPLEMENTED + TESTED_MOCK | contract tests 11/11 vs pinned fixtures (PR #66) |
| Quotes + rates endpoint + checkout pricing | IMPLEMENTED + TESTED_MOCK/PG | application 8/8, repo PG 1/1, api route 2/2 (PR #67) |
| Fulfillment ready→dispatch worker + booking | IMPLEMENTED + TESTED_PG | worker acceptance 3/3 incl. 100 replays → 1 booking (PR #68) |
| Biteship webhook + inbox | IMPLEMENTED + TESTED_PG/MOCK | route gate 1/1 + inbox dedupe in acceptance (PR #68) |
| Server-authorized picked→shipped / delivered→completed | IMPLEMENTED + TESTED_PG | acceptance test 1 (PR #68) |
| Customer tracking + admin shipment visibility | IMPLEMENTED + TESTED_MOCK | tracking gate 1/1; panel behind confirmed payment (PR #69) |
| Onboarding manual + operator checklist | DONE | docs/shipping/BITESHIP_ONBOARDING_MANUAL.md (PR #70) |
| Full implementation merged to main | DONE | main 8634dc5 (PR #65 + consolidated PR #71; 5/5 checks green) 2026-11-01 |
| Issue #73 P0-A atomic pilot quota | IMPLEMENTED + TESTED_POSTGRES | advisory-lock bounded claim; 5 hardening tests (count/budget/concurrency/ambiguous/GREATEST repricing) apps/worker/tests/shipping-hardening.test.mjs |
| Issue #73 P0-B strict SKU dispatch | IMPLEMENTED + TESTED_POSTGRES | dispatchBlockers + held/blocked_reason/audit + operator requeue; partial/missing profile never books; exact item payload asserted |
| Issue #73 P0-C subsidized free shipping | IMPLEMENTED + TESTED_POSTGRES/UNIT | SHIPPING_FREE_SUBSIDY_MAX_IDR lever (unset = old behavior); Rp0 customer charge, merchant_subsidy + provider_booked ledger; TX1 server-side consume; historic orders untouched |
| Issue #73 P1 instant scope | IMPLEMENTED + TESTED_UNIT | instant never offered/purchasable regression; prerequisites documented in onboarding manual |
| Browser E2E delivery-options specs | PENDING | mock-tier additions deferred to post-merge hardening |
| RC artifact publication | BLOCKED_OPERATOR | run 41314287547 waiting on the protected staging-publication approval in GitHub (owner) |
| Production deploy (mode=disabled) | BLOCKED_OPERATOR | controlled-release root bootstrap (OWNER_SETUP) + authorization.json are owner-only by design; live backend verified still d8a660d, ipaymu, db connected (read-only, 2026-11-01) |
| Sandbox acceptance (Delivered+Cancelled) | BLOCKED_EXTERNAL | needs owner Biteship account + sandbox key |
| Production deploy (mode=disabled) | PENDING | via docs/production/2026-10-26/CONTROLLED_RELEASE.md |
| Shadow / sandbox / pilot / enabled | BLOCKED_EXTERNAL | gated in order; owner activation steps in the manual |

## Release ced42f3 (Issue #73 hardening) — 2026-11-02

| Step | Verdict | Evidence |
|---|---|---|
| PR #76 merged to main (5/5 checks) | DONE | merge ced42f3; main CI run 41342967439 success |
| RC artifact published | DONE | run 41344076800 (approved as designated reviewer, bot-dispatched); artifact commerce-release-ced42f3..., zip digest 147aa65f...ae675 |
| Artifact verified + staged on VPS | DONE | /home/yubie-deploy/yubie-release-ced42f3; SHA256SUMS all OK; api image sha256:83ecff9d... worker sha256:35d8fd44...; migrations 0001–0028 |
| Root bootstrap (OWNER_SETUP) | DONE | executed for 4e799d9 after PR #80/#81 unblocked the frozen-policy gates (compose-chain + schema-baseline) |
| Deploy + authorization.json | DONE | authorization owner-approved; BACKEND_DEPLOYED_DISABLED; 63 audited commands |
| Production DEPLOYED | DEPLOYED_LIVE | main 4e799d9 live: api sha256:29faf029…, worker sha256:067a90a0…, schema 0028, admission re-enabled, ipaymu intact — see docs/production/2026-11-02/DEPLOYMENT_RECEIPT.md |
| Shipping execution mode | disabled (inert) | rates → unavailable/provider_unconfigured; webhook accepts+ignores; activation per onboarding manual |

## COM-03 dispatch safety — 24 December 2026 (local branch; not merged, not reviewed, not CI-verified)

Base: main `67a00d7f6ad06a1ee94a91c74167e657308bcaf9`. Branch
`fix/com-03-biteship-lifecycle`. Every row marked TESTED_PG ran on a disposable
PostgreSQL 17 with a fake provider transport. **Nothing in this section is a
provider, sandbox, deployment or acceptance result.** The same test files were
also run against an unmodified export of main: worker hardening 10 pass /
21 fail, worker dispatch 3 pass / 1 fail, shipping schema 5 pass / 2 fail,
domain transitions 3 pass / 1 fail. Every pre-existing test passes there too,
and the Biteship adapter contract suite is 12/12 on both sides (it was not
changed).

| Item | Verdict | Evidence |
|---|---|---|
| Pilot usage undercount across the booking transition (the #108 correction is absent on main) | IMPLEMENTED + TESTED_PG | one-statement usage snapshot; admission, acceptance and repricing share one advisory lock. Reproduced on main: one booking too many admitted |
| Admission cost is the provider's, never the customer's charge | IMPLEMENTED + TESTED_PG | consumed quote's provider amount; unknown historical cost reserves the whole budget. Reproduced on main: two Rp0-charge shipments admitted into a smaller budget |
| Durable send marker and versioned leases | IMPLEMENTED + TESTED_PG | a marked attempt is never replayed; stale attempts cannot mark, block, refuse or overwrite; unsent loops end in a recoverable failure |
| Late booking reconciles exactly once | IMPLEMENTED + TESTED_PG | folds by current attempt, or by unique reference for pre-marker rows; unmatched evidence reserves worst-case budget for its own shipment only |
| Unknown outcome recovered from a provider event by reference | IMPLEMENTED + TESTED_PG | `apps/worker/tests/shipping-dispatch.test.mjs`; one authoritative read, no second create. Reproduced on main: never recovered |
| Send marker re-validates holds, refunds and recalls in the same transaction | IMPLEMENTED + TESTED_PG | a recall landing after the pre-check never reaches the provider. Reproduced on main: provider POST sent |
| Migration 0029 lease protocol | IMPLEMENTED + TESTED_PG | fresh and upgrade rehearsal in `packages/persistence/tests/shipping-schema.test.mjs`. **Number provisional:** main ends at 0028 and the unmerged #105 stack uses 0029–0030 |
| Operator release of an unknown outcome with no provider order | IMPLEMENTED + TESTED_PG | rehearsed once by a test, never used for real; no in-app command yet |
| Public provider contract re-verified | DONE (documentation only) | `BITESHIP_API_NOTES.md`, 2026-12-24. Three open discrepancies recorded, none changed |
| Release policy for a 29th migration | BLOCKED_OPERATOR | production runs schema 0028; `scripts/production/release_policy.py` accepts only listed deployed baselines, so a reviewed boundary is needed before any release carrying 0029 |
| Release policy boundary for a 29th migration (26 December 2026) | IMPLEMENTED + TESTED_UNIT | On this branch, unmerged and not yet independently reviewed: `validate_migration_baseline` in `scripts/production/release_policy.py` accepts `expected[:28]`, the deployed 0028 state recorded in the 2026-11-02 deployment receipt, beside `[:22]`, `[:25]`, `[:26]` and the exact match; `[:24]` and `[:27]` stay blocked. Command: `python3 scripts/tests/release_policy_test.py` (14 tests, OK). It resolves the row above only once merged; CI evidence is the pull request's own checks, and accepting a baseline never approves a release |
| Independent review (A18) | PENDING | not performed at the time of writing |
| CI on this branch | NOT RUN | local verification only |
| Sandbox A, delivered (A04) | BLOCKED_EXTERNAL | needs the sandbox key through the `biteship-sandbox` workflow environment and the owner's dashboard simulation |
| Sandbox B, cancelled (A05) | BLOCKED_EXTERNAL | historical cancellation only; needs a new reference and a confirmed terminal lookup |
| Production pilot (A06) | BLOCKED_OPERATOR | separate authorization |
