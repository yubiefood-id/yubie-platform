# Recovery and learning

## Pauses

| Event | Signal | Action |
|---|---|---|
| Quota window exhausted | the provider reports its usage limit (`usage limit reached for 5 hours` is the known wording) | post `quota, resumes <time>`; start nothing; the next Wake resumes the interrupted Run. No credit purchase, no provider switch. |
| Host restarted, PC slept | a Run thread is `interrupted` or `failed` | resume once with one message; a second interruption becomes a needs-owner line |
| A Run waits on a question | `pendingRequestCount` above zero for one Wake | interrupt it; record `LOCAL: asked a question` |
| A Run is stuck for another reason | no change across two Wakes | interrupt it; record `LOCAL: no progress`; the owner decides |

## Checkpoints

Write to the Beads task at every step that changes durable state: claim, launch, PR opened, review posted, task closed. A restart then reads state instead of replaying a request. The `clientRequestId` of a launch is the task ID, so a replay is harmless.

## Lessons

At most one lesson per Wake, tied to the Run it came from.

1. Name the observed failure, inefficiency or technique, with evidence: the thread, the PR, the command output.
2. Classify the cause: code, architecture, instructions, tool usage or runtime.
3. Store it: `bd remember "<lesson>"` and a note on the Goal epic.
4. Change a rule or a skill only when the evidence justifies it, as a pull request from a `cto-loop/*` branch that the owner merges.

The Orchestrator may propose changes to its own rules. It never grants itself permissions, raises limits or changes acceptance criteria.

## Secrets

Never print a secret. Never read `~/.ssh`, `~/.config/t3-bridge`, `.env.local` or any `.env*` file. The repository is public: anything a Run writes into a commit, a PR body or a comment is published at once.
