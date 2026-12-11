# Spec 136 — Switch with update

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The user merged a pull request on GitHub and said "I merged the PR". The agent ran `fetch`, then `switch` to master. JHarness refused: local master was 6 commits behind `origin/master`, from before `.jharness/` was added, so checking it out would have removed `.jharness/agents/tester/agent.json`. The rule worked, but the end state the user wanted (master at `origin/master`) had the `.jharness/` already in the working tree; only the stop on the way was stale. The user had to run `git switch master && git pull --ff-only` by hand.

```js
api.git({op: "fetch"});
api.git({op: "switch", branch: "master", update: true});
// asks: git switch master (fast-forward to origin/master: 6 commits)
```

## Roadmap items

- git: `switch` with `update: true` fast-forwards the branch to its upstream, then switches; `.jharness/` is checked against the end state (D-171, spec 136)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After I merge a pull request, the agent can move to the updated main branch without asking me to run git by hand | User, 2026-12-10 ("I merged the PR"; the agent had to ask for `git switch master && git pull --ff-only`) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `{op:"switch", branch, update?}`: with `update: true` and a local branch whose upstream is a remote branch, the branch ref moves to the upstream as last fetched, then git switches to it. No fetch runs; offline mode doesn't refuse it. On the current branch it fast-forwards in place (`merge --ff-only`). The result starts with `Fast-forwarded B from OLD to NEW (N commits, origin/B).` |
| AC-02 | It is a git write like `switch`: it asks in `ask` and `accept-edits` unless a rule allows it, plan mode denies it, `auto` runs it. The question names the move: `git switch master (fast-forward to origin/master: 6 commits)`, or `(already at origin/master)`. Requests it can't do fail before asking. |
| AC-03 | Security. Every check runs before any ref moves: the `.jharness/` check compares HEAD with the upstream's commit, and a change there is refused as today, with no ref moved. A branch that isn't an ancestor of its upstream (diverged, or with local commits) is never moved. A branch checked out in another worktree is never moved. The ref moves with `update-ref REF NEW OLD`, so a concurrent change fails it; no force option is reachable (no `-f`, `-B`, `+`, `--force`). Branch names are checked as today. If git refuses the switch (local changes it would lose), the ref goes back. Without `update`, argv and refusals are unchanged. |
| AC-04 | When a plain `switch` is refused for `.jharness/`, and the branch is only behind its upstream, whose `.jharness/` matches HEAD's, the error adds that and suggests `update: true`. Otherwise the message is unchanged. |
| AC-05 | `update` with `create`, a non-boolean `update`, a branch with no upstream, an upstream that is a local branch, and an upstream not fetched yet each fail with a clear error, before asking, and change nothing. A branch with no local copy has nothing to move: it switches as plain `switch` does. |
| AC-06 | Undo: `/undo` doesn't move the branch back; its note names `git switch with update`, and the result names the old commit. |
| AC-07 | Security regression: a plain `switch` to a branch that exists only as a remote branch (git makes the local branch from it) is checked against that remote branch's `.jharness/`. Before, the check looked for a local branch, found none and let the switch through. |
| AC-08 | `api.d.ts`, `docs/api.md`, the user guide's git section, D-171, Q182 and the roadmap say so. |

## Out of scope

- Fetching inside `switch` (the agent runs `fetch` first; see D-171).
- Updating branches other than the target, or rebasing a diverged branch.
- `pull` and `pr` (spec 135 changes `pr`).

## Dependencies and assumptions

- Typed git operations and their hardening (D-055); `switch` and the `.jharness/` rule (D-148).
- git 2.x: `for-each-ref --format=%(upstream)`, `rev-list --count`, `update-ref` with an old value, `worktree list --porcelain`.

## Open questions

None.
