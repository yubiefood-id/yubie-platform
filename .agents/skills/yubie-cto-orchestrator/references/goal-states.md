# Goals, tasks and the Beads mapping

Chapter 09 states the Goals and their acceptance. Beads holds their state. Neither does the other's job, and neither may drift: the 09:00 Wake compares them.

## Shape

- One Beads epic per Goal: title `ID · name`, type `epic`, labels `cto-loop` and the lower-case ID, priority from chapter 09. Find an epic by its ID in the title before creating one.
- Implementation tasks are children of the epic (`bd create "..." --parent <epic>`). A Run works on one task. A merged pull request closes its task, never the Goal.
- Each epic's description carries the record the owner needs: objective, acceptance gates, dependencies, Workstream, current Run link, branch and worktree, base SHA, candidate SHA, implementation status, review status, provider acceptance status, blockers, evidence links, next action. Update it with `bd update <id> --append-notes`.
- Existing issues are linked by naming them in the epic's description. The loop never closes, reopens or re-parents an issue it did not create.

## Lifecycle

```
Discovered -> Ready -> Planning -> Implementing -> Verifying -> Independent review
   -> Awaiting merge -> Engineering-closed -> Awaiting external acceptance -> Production verified
Blocked (LOCAL or EXTERNAL) can happen in any state and returns to the state it came from
```

| State | In Beads | Set by |
|---|---|---|
| Discovered, Ready | open | the Orchestrator |
| Planning to Verifying | in_progress | the Orchestrator, when it claims |
| Independent review, Awaiting merge | in_progress, with the PR number in a note | the Orchestrator |
| Engineering-closed | closed, only when every task is closed | the Orchestrator, after a merged PR |
| Awaiting external acceptance, Production verified | notes on the closed epic | the owner, with a receipt |
| Blocked | a note starting `LOCAL:` or `EXTERNAL:` with the exact missing requirement | the Orchestrator or a Run |

Gate PASS for A01 to A22 is the owner's signature. The loop records evidence and never sets a gate.

## Dependencies

Copied from the chapter 09 graph, as the retained controller encodes it (`packages/yubie-cto/controller.ts:6-13`).

| Goal | Depends on |
|---|---|
| REC-01, CH-01 | none |
| CORE-01, COM-01 | REC-01 |
| OPS-01 | CORE-01 |
| COM-02 | CORE-01, COM-01, OPS-01 |
| COM-03 | COM-02, OPS-01 |
| COM-04 | COM-02 |
| WA-01 | CORE-01, COM-02, COM-03 |
| SHEET-01 | CORE-01 |
| ERP-01 | COM-03, COM-04, SHEET-01 |
| ERP-02 | ERP-01 |
| CH-02 | ERP-02, CH-01 |
| ADV-01 | CH-02 (deferred by chapter 09; never dispatched) |

Add one with `bd dep add <dependent> <blocker>`.

## Migration registry

One Beads issue per migration number: title `Migration NNNN · name · Goal`, label `migration-registry`. The Orchestrator creates it and names the Run in the description before that Run writes a migration file. A Run never invents a number. When two pieces of work want the same number, the one that merges first keeps it and the other renumbers under a new registry entry.
