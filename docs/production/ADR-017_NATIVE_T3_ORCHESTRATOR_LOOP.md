# ADR-017: Engineering Orchestrator runs as a native T3 thread

- Status: ACCEPTED FOR A PILOT (2026-12-26). Active from 28 December 2026 to 2 January 2027; the owner decides on 2 January whether to continue or stop.
- Supersedes: none. Bounds: the Yubie CTO runner on `feature/yubie-cto` in the T3 Bridge repository (456-line controller, 79 passing tests) is retained but is not in the dispatch path during the pilot. No change to ADR-011: the loop is an engineering plane, not a customer transaction path.
- Scope: how autonomous engineering work on this repository is selected, started and stopped.

## Context

- The owner asked for one always-on Orchestrator that runs the chapter 09 backlog toward production without approval prompts. A controller was built for it: durable SQLite intent ledger, single-flight dispatch, a shared request budget and fail-closed thread checks.
- As configured it could not make progress. Its budget unit was one model round trip, so `--daily-requests 12` minus a five-request reserve left 7 model calls a day for every agent combined. Worker slots were single-use and at most two existed. Acceptance was valid for one exact main SHA, so any merge reopened every Goal. Workers were told not to publish, so no Candidate reached review.
- The Bridge refused Full Access launches on the shared host. T3 now defaults new threads to Full Access and already provides per-thread worktrees, pull-request create, watch and merge tools, archive, and scheduled tasks.
- Mission 001 (threads E00–E11) ended on its time budget on 14 December with 20 PRs open and empty review lists. The Orchestrator had never completed an unattended turn.
- The plan was reviewed twice in one session: a CEO review with an outside Codex review (ten findings, all resolved) and an engineering review (19 findings, all mapped to tasks).

## Decision

1. The Orchestrator is one GLM Full Access thread in the T3 `yubie-platform` project, woken by a T3 scheduled task (every 60 minutes and at 09:00 local time), running the procedure in [chapter 16](../operations-os/16-cto-loop.md). The agent procedures live in `.agents/skills/yubie-cto-orchestrator` and `.agents/skills/yubie-run-worker`.
2. Beads is the system of record for Goal state. Chapter 09 remains the canonical statement of Goals. `bd ready` is the admission oracle.
3. Publication grant (owner, 26 December 2026): until 2 January 2027 the loop may push branches named `cto-loop/*` and open pull requests from them. It never merges, releases, deploys, activates or changes providers. The grant ends when the scheduled task is disabled or on 2 January 2027.
4. Two Goal states are kept apart. A merged pull request closes its own implementation task. A Goal is Engineering-closed when every task on its Beads epic is merged after Independent Review; that unlocks engineering in dependent Goals. Gate PASS (A01–A22) needs a receipt and the owner's signature.
5. Independent Review is run by the Orchestrator on the pull request's exact head with `codex exec --sandbox read-only`. The verdict names the head, a new push voids it, and the owner merges only on a verdict that names the current head.
6. Migration numbers are allocated by the Orchestrator in a Beads registry. Two Runs never write migrations at once.
7. The existing controller is neither deleted nor used for dispatch. Its ledger is promoted into the loop only after a named failure during the pilot: a duplicate Run, a daily-limit overrun, one rule broken twice, or the need to run while the owner's computer is off.

## Consequences

- Sessions are visible in the T3 project and no Bridge policy changes. Single flight and the daily limits are rules in chapter 16, not code, until a failure justifies code. Chapter 16 is the only home of the loop's numbers, and they are starting guesses until the first week measures cost per Run.
- Limits count per local calendar day. This differs from the retained controller's UTC ledger; a promoted kernel follows chapter 16.
- Nothing runs while the owner's computer is off. Production and release keys leave the agent's account before any always-on phase.
- The pilot passes only with at least one merged, independently reviewed PR, at least one consequential commit or PR from a timer-started Wake, and at most 120 minutes of owner attention, counted across setup, hand-triggered Wakes, reviews, merges, troubleshooting and recovery. The kill line itself lives in chapter 16.
- If the pilot misses its kill line, the rules stay and the owner runs them by hand. No kernel work starts.
