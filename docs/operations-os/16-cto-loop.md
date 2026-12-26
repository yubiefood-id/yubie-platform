# CTO loop: how the engineering Orchestrator runs

CTO · 26 December 2026 · [source baseline](13-recovery-baseline.md) at 67a00d7f6ad06a1ee94a91c74167e657308bcaf9 · state: PROPOSED, 7-day test with kill date 2 January 2027

Backlog: [chapter 09](09-roadmap-acceptance.md). Terms: [glossary](11-support-reference.md). Decision record: [ADR-017](../production/ADR-017_NATIVE_T3_ORCHESTRATOR_LOOP.md).

## Scope and unknowns

The Orchestrator is one GLM Full Access thread in the T3 `yubie-platform` project, titled "Yubie CTO". A T3 scheduled task wakes it every 60 minutes and at 09:00 Asia/Bangkok. Each Wake runs the eight rules below and nothing else. The loop produces Candidates and evidence. The owner reviews, merges, deploys, signs, and logs one number a day: the minutes spent on loop output.

Unknown until the first Wake: whether a scheduled T3 run inherits Full Access. Probe it before Wake 1 (step 0 below). The daily limits in rule 3 are starting guesses until the first week measures cost per Run.

## Rules

1. **Start from Beads, not from memory.** Read `bd ready`, the Run threads and the open loop PRs. A Wake that cannot read Beads posts "Beads unavailable" and starts nothing.
2. **One Goal, one Run.** Finish in-flight work first: a Candidate without Independent Review, then a PR waiting on CI or review. Otherwise take the first Goal `bd ready` returns in chapter 09 priority order. Start at most one new Run per Wake, in a fresh T3 worktree, with a brief that names the Goal, the files it owns and what done means. A Run may start at most two read-only children (research, review, tests); they never write.
3. **Respect the daily limit.** No new Run after 3 Runs today, or while 2 loop PRs are open unreviewed. Post "finish first" and spend the Wake on review and evidence.
4. **Stop at the open PR.** A Run leaves a finished PR with redacted evidence and fixes what CI finds. The loop never merges, deploys, activates, changes a provider, admits a payment or touches production credentials. The owner merges after Independent Review.
5. **Name every blocker.** Record an EXTERNAL blocker in Beads with the exact missing requirement, then continue independent work. Post each blocker once, in the CTO thread. Re-check EXTERNAL blockers at the 09:00 Wake.
6. **Close on paper.** When a PR merges or closes, update the Goal's Beads epic (Engineering-closed, or re-opened), archive the Run thread and remove its worktree. Never archive a thread with an open PR, never remove a worktree with unpushed commits, never delete a transcript.
7. **Learn once per Wake.** At most one lesson per Wake, stored in Beads and tied to the Run it came from. Changes to this file are a PR from the Orchestrator; only the owner merges them.
8. **Treat quota and interruption as pauses.** When the provider reports its usage window exhausted, or a Run is interrupted, stop and post the reason with a resume time. The next Wake resumes the interrupted Run once; a second interruption becomes a needs-owner line. It never starts a second Run for that Goal.

Each Wake ends with one status line in the CTO thread: `wake · time · started / waiting / blocked · runs today k/3 · open loop PRs m/2`. The 09:00 Wake adds a five-line daily report: merged, new PRs, blockers, pauses, lessons.

## First Wake (28 December 2026, started by hand)

0. Probe: create the scheduled task on a new thread, run it once, read its `runtimeMode`. If it is not `full-access`, launch the CTO thread by hand at Full Access and bind the task to it.
1. Create one Beads epic per Goal (14), keyed by ID, with dependencies copied from chapter 09. Link each existing issue under a Goal or close it as superseded, naming the Goal.
2. Link the four pinned originals (E04, E03, SHEET-01, A2) in their Goal epics as history. Archive the parked "Yubie CTO - Parked (runner pending)" thread.
3. Start Run 1 for COM-03: push `dd4b610`, open the PR, run the five checks, request Independent Review (A18).

## Not yet in the loop

Dedicated runner, deterministic kernel (the existing `packages/yubie-cto` controller), Swarms with write access, automatic Beads sync, PR-event wakeups. Each is added only after a named failure in the test says it is needed: a duplicate Run, a limit overrun, one rule broken twice, or the need to run while the owner's computer is off.

## Kill or continue

By 2 January 2027, if the loop has not produced at least one merged, independently reviewed PR with at most 2 hours of owner attention in total, stop building the Orchestrator: keep this rule file, run it by hand, and start no kernel work.
