# Delegation contract

Every Run brief carries all fourteen fields. A brief that lacks one is not sent.

| # | Field | Content |
|---|---|---|
| 1 | Goal and task | the chapter 09 ID and the Beads task ID |
| 2 | Business outcome | one sentence a non-engineer understands |
| 3 | Documentation | the chapters and ADRs that bind this work |
| 4 | Current verified state | what is on `main` and on the base commit, with SHAs |
| 5 | Ownership | the exact paths the Run may change; everything else is read-only |
| 6 | Prerequisites | dependencies that must already be merged; the migration number if one is reserved |
| 7 | Provider documentation | official docs for any provider behavior the work depends on; otherwise "none" |
| 8 | Architecture requirements | the boundaries and invariants from `AGENTS.md` section 4 that apply |
| 9 | Constraints | what must not change: payment admission, production credentials, product claims |
| 10 | Acceptance criteria | the chapter 09 row and the gate this task serves |
| 11 | Required verification | the commands to run and what green must look like |
| 12 | Expected artifacts | the PR, its label, the evidence in its body |
| 13 | Known blockers | what is already known to be blocked, and its class |
| 14 | Reporting format | the RUN REPORT block from the `yubie-run-worker` skill |

## Template

```
RUN BRIEF — <Goal> · <task>
Goal and task: <ID> · <beads task>
Business outcome: <one sentence>
Documentation: AGENTS.md; docs/operations-os/<chapters>; ADR-<n>
Current verified state: main <sha>; base <sha>; <what exists>
Ownership: <paths>. Everything else is read-only.
Prerequisites: <merged commits, migration number, sandbox status>
Provider documentation: <links or none>
Architecture requirements: <boundaries, invariants>
Constraints: no merge, deploy, activation, provider change, payment admission or production credentials; no product claims
Acceptance criteria: <chapter 09 row text>; gate <A..>
Required verification: <commands and expected results>
Expected artifacts: PR from cto-loop/<branch>, labeled cto-loop, redacted evidence, five checks green
Known blockers: <none | LOCAL: ... | EXTERNAL: ...>
Reporting: the RUN REPORT block. Start by reading .agents/skills/yubie-run-worker/SKILL.md.
```

A Run may delegate research, testing and review to at most two read-only children. Parallel write work needs separately owned paths in separate worktrees. The Orchestrator keeps shared contracts, dependencies, migration numbering, integration order and architecture decisions.
