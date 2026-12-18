# Recovery baseline and engineering evidence

Observed 18 December 2026. Engineering owns this ledger. Source [43e3acf2e6cca527e7dec8e9811ee7b32edb1d84](https://github.com/yubiefood-id/yubie-platform/commit/43e3acf2e6cca527e7dec8e9811ee7b32edb1d84) is the merge of [#119](https://github.com/yubiefood-id/yubie-platform/pull/119), the handbook successor to the [#118](https://github.com/yubiefood-id/yubie-platform/pull/118) source recovery. Keep [chapter 09](09-roadmap-acceptance.md) as the backlog. This ledger records one observation window. Refresh before release.

## REC-01

Mission 001 ended on 14 December after its time budget expired. The approval query returned no outstanding requests. Do not resume it as a live grant. The prior independent review (ordinal 18) rejected #117 and retained #116 as correction material. The implementation plan (ordinal 19) confirmed unresolved late booking handling. Neither reviewed this new baseline for deployment. The registered checkout reported a separate topic branch and eight unstaged prompt deletions. Preserve these files and worktrees. Local HEAD, unpublished objects and full worktree inventory require an authorized host report. Graphify doctor in the isolated source subset could not find CLI or graphs. Repeat on the registered checkout before relying on impact results.

GitHub reported 20 open PRs. This table covers the requested recovery stack. Counts are changed paths relative to each PR base. All eight had empty GitHub review lists at observation. Historical agent findings have separate provenance.

| PR | Source branch | Exact commit | Original base | Paths |
|---|---|---|---|---|
| [#105](https://github.com/yubiefood-id/yubie-platform/pull/105) | `review/checkout-recovery-de4d295` | [8d8f7c44a](https://github.com/yubiefood-id/yubie-platform/commit/8d8f7c44a2b8e5fdc3039adb72d4d357e9cf5a3d) | main | 48 |
| [#109](https://github.com/yubiefood-id/yubie-platform/pull/109) | `review/checkout-recovery-integrated-20261205` | [b3c66aa7f](https://github.com/yubiefood-id/yubie-platform/commit/b3c66aa7f7d6cf8fa31a5a3e1d8e7b56f1b8699f) | review/checkout-recovery-de4d295 | 8 |
| [#112](https://github.com/yubiefood-id/yubie-platform/pull/112) | `fix/b2b-email-on-checkout-baseline-20261205` | [f2f1edc61](https://github.com/yubiefood-id/yubie-platform/commit/f2f1edc6115d942bf7b47dcfb51b2ffe95836355) | review/checkout-recovery-integrated-20261205 | 2 |
| [#113](https://github.com/yubiefood-id/yubie-platform/pull/113) | `fix/biteship-rate-service-class-20261205` | [32287ecb2](https://github.com/yubiefood-id/yubie-platform/commit/32287ecb2094d0775c989899127342eea7132f12) | fix/b2b-email-on-checkout-baseline-20261205 | 2 |
| [#114](https://github.com/yubiefood-id/yubie-platform/pull/114) | `review/checkout-recovery-token-comparison-20261206` | [fdf2ca9a5](https://github.com/yubiefood-id/yubie-platform/commit/fdf2ca9a5694b0e0166d81940f04dbcb1745a029) | fix/biteship-rate-service-class-20261205 | 2 |
| [#115](https://github.com/yubiefood-id/yubie-platform/pull/115) | `review/checkout-recovery-wa-window-tests-20261207` | [ac8ac772e](https://github.com/yubiefood-id/yubie-platform/commit/ac8ac772e62bbc3a9551a8c1d60020763e893f9d) | review/checkout-recovery-token-comparison-20261206 | 1 |
| [#116](https://github.com/yubiefood-id/yubie-platform/pull/116) | `review/checkout-recovery-pilot-accounting-20261207` | [e00d7796e](https://github.com/yubiefood-id/yubie-platform/commit/e00d7796e1aa3f7120bd7faf81723e40322ee89f) | review/checkout-recovery-wa-window-tests-20261207 | 5 |
| [#117](https://github.com/yubiefood-id/yubie-platform/pull/117) | `review/mission-001-checkout-recovery` | [b0da7cd7c](https://github.com/yubiefood-id/yubie-platform/commit/b0da7cd7c963174e7e153443250009f814617773) | main | 25 |

## Integration decisions

- **105 / COM-01**. Manual Maps fallback and location proof span API, web, validation, shipping quotes and DB. The branch also touches CI, lockfiles and Dockerfiles. Keep #118 dependency floors. Review 0029 origin binding and 0030 FK with fresh and upgrade tests before importing any dependent code. Compare with 109, 106 and 107. Test denied geolocation, valid manual city, expired pin and reload.
- **109 / COM-01 and COM-03**. Delayed saved-address state and shipment mutations overlap 105 and 116. Reproduce entering manual address before account fetch completes. A delayed response must leave edited fields and selection consistent. Run address browser tests and PostgreSQL lease races separately.
- **112 / B2B**. Main already throws on a failed lead lookup while a successful missing record completes. The handler differs in comments and the tests differ in retry coverage. Six main growth-email fixture tests passed in an isolated Node harness. Retain main and port only missing eventual-retry assertions if needed.
- **113 / COM-03**. Main classifies an opaque service code with same_day type as scheduled. Its code fallback is case-sensitive. Replaying the branch regression against main produced four mismatches including uppercase legacy codes. Restrict changes to the classification and its tests. Trace both paid and subsidized quotes. Never infer actual pickup schedule from the internal exclusion flag.
- **114 / COM-02**. Isolate defensive token comparison from the stacked tree. Review payment-webhook and token-comparison tests for unequal byte lengths and missing credentials. Preserve iPaymu callback authentication and the inactive Xendit boundary. Equivalence remains unproved.
- **115 / WA-01**. A worker test change for the reply window and human takeover. Compare the added assertions with main outbox-delivery coverage and run boundary cases against the existing sender. Real transport remains unverified.
- **116 / COM-03**. Correction candidate only. Branch adds migration 0031 after 105's 0029–0030. Main ends at 0028. Never apply 0031 alone. Inspect claim, send marker, stale acceptance, price change and requeue under concurrent leases. A late success must reconcile exactly once without permanent pilot blockage or a second POST. Race a refund/recall against the send marker and require revalidation in the same transaction. Retain worst-case budget and pending liabilities. Require real PG crash/replay proofs, migration rehearsal, independent review and both sandbox journeys.
- **117 / preservation**. [Run 49248022400](https://github.com/yubiefood-id/yubie-platform/actions/runs/49248022400) failed filesystem scan, image scans and browser E2E. Quality and persistence succeeded. Earlier review found nine identical and sixteen older variants versus 116. Retain as evidence. Never use this older checkout to overwrite shipping or dependency recovery. The original run remains failed regardless of later main results.

## Evidence ledger

| Observation | Result | Limits |
|---|---|---|
| [Main CI 50262795180](https://github.com/yubiefood-id/yubie-platform/actions/runs/50262795180) | Five distinct successful jobs on main push attempt 1 | Test results scoped to this SHA. Catalog candidate, browser evidence and SBOM listed |
| [RC 50265140032](https://github.com/yubiefood-id/yubie-platform/actions/runs/50265140032) | Waiting at protected publish | No approved immutable release digest established here |
| [Release verification](../../.github/workflows/release-candidate.yml) | P0 discrepancy. Existing filter accepts five matches with quality repeated and persistence absent | Require independent workflow identity, run, attempt and distinct-name verification before publication. Any enforcement change requires workflow review |
| [Shipping history](../shipping/EVIDENCE_LEDGER.md) | Historical cancellation | Obtain current delivered and separate cancelled receipts with inbox and database evidence |
| [Payment boundaries](../operations/IPAYMU_ACCEPTANCE_BOUNDARIES.md) | Prior merchant and local evidence | Genuine callback, authoritative matching transaction and actual settlement still require receipts |
| [Controlled release history](../production/2026-11-02/DEPLOYMENT_RECEIPT.md) | Previous runtime only | Read current backend, worker, storefront, admin and bot identities separately |

## Corrections to working assumptions

| Source section | Finding | Action and owner |
|---|---|---|
| 02 baseline | Historical merge and deployment examples can drift | CTO re-pin current main, run IDs and runtime on each release |
| 04 critical flow and 06 events | Proposed invoice and projection intents lack verified runtime evidence | Finance and engineering trace actual DB effects before accepting A07/A13/A16 |
| 05 registry | Sixty tabs describe a proposal. XLSX intake does not establish sync | Sales and CTO reconcile existing workbook IDs, ownership and fields before writes |
| 07 Biteship and 08 webhook controls | Static configured header has different guarantees from iPaymu HMAC. Retries depend on registration | Follow [provider register](14-provider-contracts.md) and validate actual dashboard settings |
| 10 release | Intended five distinct jobs exceed count-only enforcement | Release operator verify same trusted CI run and stop on ambiguity |
| Infrastructure README, topology | Retained Xendit-first paragraph is historical | ADR-013 iPaymu governs new direct checkout, no switch of in-flight PSP |

No runtime approvals are conveyed here. Use [execution and acceptance](15-execution-and-acceptance.md) for the evidence required to change a verdict.

## Follow-up candidates on this baseline

- [#120](https://github.com/yubiefood-id/yubie-platform/pull/120) at 7c6bbec324e424f98cb960a02a6ca464c2670337 ports the reviewed #113 rate fix and test onto main. Independent ordinal 19 supported the focused change. Twelve adapter and six email tests passed using a partial transpiled workspace with minimal exports. Full type checking and integration evidence require CI.
- [#121](https://github.com/yubiefood-id/yubie-platform/pull/121) at 72f2dfc63468f0807f5eebcd75c86412f96594df provides a read-only check. Sixteen local verifier tests passed. The pure verifier accepted captured main run metadata. The authenticated CLI path and workflow enforcement are separate. Ordinal 19 rejected publication pending correction.

Recheck each head and all five jobs directly in GitHub. These observations do not establish deployment or independent approval of the resulting PRs.
