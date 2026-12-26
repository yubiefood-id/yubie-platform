# ADR-017: Engineering Orchestrator runs as a native T3 thread

- Status: PROPOSED (2026-12-26). Active for a 7-day test from 28 December 2026; kill date 2 January 2027.
- Supersedes: none. Bounds: the Yubie CTO runner on `feature/yubie-cto` in the T3 Bridge repository (456-line controller, 79 passing tests) is retained but is not in the dispatch path during the test. No change to ADR-011: the loop is an engineering plane, not a customer transaction path.
- Scope: how autonomous engineering work on this repository is selected, started and stopped.

## Context

- The owner asked for one always-on Orchestrator that runs the chapter 09 backlog toward production without approval prompts. A controller was built for it: durable SQLite intent ledger, single-flight dispatch, a shared request budget and fail-closed thread checks.
- As configured it cannot make progress. Its budget unit is one model round trip (`scripts/glm_coding_transport.py:149`), so `--daily-requests 12` minus a five-request reserve leaves 7 model calls a day for every agent combined. Worker slots are single-use and at most two exist (`controller.ts:148-151`). Acceptance is valid for one exact main SHA (`cli.ts:37`), so any merge reopens every Goal. Workers are told not to publish (`controller.ts:169-171`), so no Candidate reaches review.
- The Bridge refuses Full Access launches on the shared host (`apps/bridge/server.ts:168`). T3 now defaults new threads to Full Access and already provides per-thread worktrees, pull-request create, watch and merge tools, archive, and scheduled tasks.
- Mission 001 (threads E00–E11) ended on its time budget on 14 December with 20 PRs open and empty review lists. The Orchestrator has never completed an unattended turn.

## Decision

1. The Orchestrator is one GLM Full Access thread in the T3 `yubie-platform` project, woken by a T3 scheduled task (every 60 minutes and at 09:00 Asia/Bangkok), running the eight rules in [chapter 16](../operations-os/16-cto-loop.md).
2. Beads is the system of record for Goal state. Chapter 09 remains the canonical statement of Goals. `bd ready` is the admission oracle.
3. The loop's authority ends at an open pull request. It never merges, deploys, activates or changes providers. Independent Review (gate A18) stays with Codex High unless chapter 09 is amended.
4. Two Goal states are kept apart: Engineering-closed (merged after Independent Review) unlocks dependent engineering; Gate PASS (A01–A22) needs a receipt and the owner's signature.
5. The existing controller is neither deleted nor used for dispatch. Its ledger is promoted into the loop only after a named failure during the test: a duplicate Run, a daily-limit overrun, one rule broken twice, or the need to run while the owner's computer is off.

## Consequences

- Sessions are visible in the T3 project and no Bridge policy changes. Single flight and the daily limits are a rule file, not code, until a failure justifies code.
- Nothing runs while the owner's computer is off. A dedicated runner is a later decision, made on measured outcomes.
- The daily limits (3 Runs, 2 open unreviewed PRs, 1 Run per Wake) are starting guesses, to be replaced by measured cost per Run.
- If the test misses its kill line (no merged, independently reviewed PR by 2 January 2027 with at most 2 hours of owner attention), the rules stay and the owner runs them by hand. No kernel work starts.
