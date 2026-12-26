# Wake procedure

One Wake is one fresh session. Nothing carries over in memory; Beads and GitHub are the state.

## Step 1: read state

| Read | Command or tool | If it fails |
|---|---|---|
| The rule file | `git fetch origin main`, then `git show origin/main:docs/operations-os/16-cto-loop.md` (a scheduled Wake runs in its own fresh T3 worktree, so the fetch matters) | post "rules missing", stop |
| Ready Goals | `bd ready` | lock: retry once after 30 s; still failing: "Beads unavailable", stop |
| Run threads | T3 `t3_thread_list` with `titleContains: "Yubie GLM"` | T3 error: post it, stop |
| Open loop PRs | `gh pr list --label cto-loop --state open --json number,headRefName,headRefOid,statusCheckRollup` | GitHub error: post it, stop |

## Step 2: reconcile, Goal by Goal

| Finding | Action |
|---|---|
| PR merged | close its Beads task; if every task on the epic is closed, mark the Goal Engineering-closed; archive the Run thread; remove its worktree when nothing is unpushed |
| PR closed, not merged | Goal back to OPEN; add a LOCAL blocker note |
| PR head differs from the head in the latest A18 verdict | void the verdict; run the review again |
| Run thread `interrupted` or `failed` | resume once with one message; a second interruption becomes a needs-owner line |
| Run thread waiting, `pendingRequestCount` above zero | interrupt it; record a LOCAL blocker |
| Run ended with no PR | LOCAL blocker; no retry in this Wake |
| Beads epic and thread disagree | Beads wins; correct the epic from the thread's PR state |

## Step 3: limits

- Runs today: Beads Run tasks created today, local calendar day. Three or more: "finish first".
- Open unreviewed loop PRs: labeled `cto-loop`, open, without an A18 verdict on the current head. Two or more: "finish first".
- Nothing in flight and `bd ready` empty: post nothing, end.

## Step 4: choose

1. A Goal with a Candidate that lacks a review, or a PR waiting on CI or review.
2. Otherwise the first line of `bd ready`, in chapter 09 priority order (P0 before P1; on the critical path first).

## Step 5: claim and launch

See `session-management.md`.

## Step 6: report

```
wake · 2026-12-28T09:00+07:00 · started COM-03 run <link> · runs today 1/3 · open loop PRs 0/2
```

The 09:00 Wake adds:

```
DAILY · merged <n> · new PRs <n> · blockers LOCAL <n> EXTERNAL <n> · pauses <n> · lessons <n> · ready <n>
```

and, if the Beads epics do not match the chapter 09 table, one line `DRIFT · <missing or extra IDs>`.

## Stop lines

| Line | Trigger | What starts |
|---|---|---|
| rules missing | chapter 16 not on `main` | nothing |
| Beads unavailable | locked after one retry, or unreadable | nothing |
| finish first | a daily limit | nothing new; review and evidence only |
| quota, resumes `<time>` | the provider reports its usage window exhausted | nothing; next Wake resumes the interrupted Run |
| needs-owner | a second interruption, or a blocker only the owner can clear | nothing for that Goal |
| error without a rule | any other failure | nothing; post the error with Goal, Run, PR and task ids |

## Stop everything

Disable the scheduled task. One call. Then archive the CTO thread if needed. Beads epics stay as history.
