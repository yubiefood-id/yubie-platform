# Sessions, worktrees and single flight

## Tools

| Need | Call | Notes |
|---|---|---|
| Start a Run | T3 `t3_thread_launch` | `runtimeMode: "full-access"`, GLM-5.4 with variant `max`, `title: "Yubie GLM — <Goal> · <task>"`, `message`: the brief, `clientRequestId`: the Beads task ID. Reuse that ID if the reply is lost. |
| Give a Run a fresh checkout | `workspaceStrategy: {type: "worktree", branch: "cto-loop/<goal>-<slug>", baseRef: "<base>", startFromOrigin: false}` | `startFromOrigin: false` when the base holds unpublished commits; otherwise the default |
| Continue an interrupted Run | `t3_thread_send` with `mode: "queue"` and the task's `clientRequestId` | once per interruption |
| Stop a Run | `t3_thread_interrupt` with its `runId` | also when it waits on a question |
| Read a Run | `t3_thread_read` | `status`, `activeRunId`, `pendingRequestCount`, `pullRequests[].state`, `runtimeMode` |
| Wait for a Run | `t3_thread_wait` with a `timeoutMs` | when it times out and returns `next`, end the turn; the next Wake continues |
| Retire a Run | `t3_thread_organize` with `action: "archive"` | only after its PR is merged or closed and Beads is updated; never delete |
| Remove a checkout | `git worktree remove <path>`, then `git branch -d <branch>` | never with unpushed commits |

The Yubie project ID is `1785b31d-40b9-4209-8548-2b7514a3ac21`. Resolve it live if that changes.

## Single flight

The Beads claim is the lock; a thread check alone proves nothing across two Wakes.

1. `bd update <task> --claim` before any launch. It is atomic: a second Wake cannot claim.
2. Launch with `clientRequestId` set to the task ID.
3. If the launch fails, `bd update <task> -s open`, add a `LOCAL:` note, and start nothing else for that Goal in this Wake.

## Restart recovery

A Wake that finds a task in progress reads its notes:

| Task note says | Do |
|---|---|
| thread link, thread alive | leave it; read its status |
| thread link, thread `interrupted` or `failed` | resume once |
| thread link, thread missing | re-launch with the same `clientRequestId` |
| no thread link | re-launch with the same `clientRequestId` |

## Visibility

The CTO thread is pinned and never archived. Run threads are top-level threads in the Yubie project, so the owner sees them. Children a Run starts are subagent threads and stay out of the main list.
