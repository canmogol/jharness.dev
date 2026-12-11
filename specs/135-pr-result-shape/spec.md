# Spec 135 — Consistent pull request result

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

Every `api.git` result has `exitCode` and `output`, except `pr`, which returned `{number, url, repository, base, head, draft}`. An agent that read a push as `p.exitCode` and `p.output` read the pull request the same way, printed "exit undefined" for a pull request that had been opened, and nearly opened a second one. Now `pr` returns git's result shape too, with its own fields kept:

```js
const r = JSON.parse(api.git({op: "pr", title: "Move the docs", base: "master"}));
r.exitCode === 0 ? r.output : "failed: " + r.output;
// "opened pull request #5: https://github.com/OWNER/REPO/pull/5 (docs-move → master)\n"
```

## Roadmap items

- git: `api.git({op: "pr"})` returns `exitCode` and `output` like every other git op (D-170, spec 135)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the agent opens a pull request, it reads the result as it reads every other git result, and doesn't mistake an opened pull request for a failure | User report, 2026-12-10 (the agent printed "exit undefined" after opening a pull request and nearly opened a second one) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A successful `pr` result has git's fields: `exitCode` 0, `output`, `truncated` false, `timedOut` false and `durationMs`, so it is a `GitResultJson`. |
| AC-02 | `output` is one line ending in a newline, as git's output does: `opened pull request #N: URL (HEAD → BASE)`, plus ` (draft)` for a draft. |
| AC-03 | `number`, `url`, `repository`, `base`, `head` and `draft` stay, unchanged; the `github.pr_created` event is unchanged. |
| AC-04 | Failures are unchanged: a pull request that wasn't opened (GitHub's refusal, a refused proxy, no token, offline, denied) throws, as other git ops do for failures the host finds; `pr` never returns a non-zero `exitCode`. |
| AC-05 | The `PullRequest` help in `api.d.ts`, `docs/api.md`, the user guide, D-170 (with a note on D-148), Q181 and the roadmap say so. |

## Out of scope

- Other `pr` behaviour: fields, approvals, errors, events.
- Changing how other git ops fail.

## Dependencies and assumptions

- Spec 114 (D-148) and its fake GitHub server in `GitHubPullsTest`.

## Open questions

None.
