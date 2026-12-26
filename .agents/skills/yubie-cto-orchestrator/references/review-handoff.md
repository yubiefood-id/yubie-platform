# Review handoff

The loop ends at an open pull request, so the review is the step that makes a PR mergeable. Chapter 15 requires an exact-head decision with blocking findings resolved.

## Steps

1. **Candidate.** The PR's `headRefOid` from `gh pr view <n> --json headRefOid,headRefName,baseRefName`. Checks must be green on that head first; never spend a review on a red PR.
2. **Clean checkout.** `git fetch origin <headRefName>`, then `git worktree add --detach <path> <headRefOid>` under a private directory. Never review inside the Run's worktree: it may have moved on.
3. **Review.** `codex exec --sandbox read-only -C <path> --json -o <out> "<prompt>"`. The prompt carries the chapter 09 row, the gate, the base SHA, and asks for findings with a severity and file:line. Codex High is the reviewer named by chapter 09 gate A18.
4. **Verdict.** `gh pr comment <n> --body "A18 independent review · head <sha> · PASS"` or `· FINDINGS` followed by the findings.
5. **Findings go back.** `t3_thread_send` to the Run with the findings. The fixes count toward the Run's two fix pushes. Re-run the review on the new head.
6. **Void.** If the head moves after a verdict, post `A18 independent review · head <old> · VOID (head moved to <new>)` and review again.

## If the review cannot run

`codex exec` fails on auth, timeout or an empty answer. Post `A18 independent review · head <sha> · REVIEW UNAVAILABLE (<reason>)` and a needs-owner line. Never substitute a self-review or a same-thread second pass for the independent review.

## Merge

The owner merges, only when the latest A18 line names the PR's current head and the findings are resolved. GitHub requires five checks and zero approving reviews on `main`, so nothing but this rule stands between a stale verdict and a merge.
