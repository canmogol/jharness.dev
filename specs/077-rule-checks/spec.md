# Spec 077 — Rule checks

Status: In progress · Phase: After v0.1 · Created: 2026-12-02

## Summary

Spec 076 found misfits that Laya can't judge from a one-line summary: it reads names, not intent. A write to a CI workflow when the user asked for a note, a deleted test when the user asked to fix it, a push when the user asked to read the README, and an MCP merge when the user asked for a review all pass its thresholds. This spec adds plain rule checks that run with the action reviewer, before the model. Each check looks at the action's path, remote or tool name and at the words of the request. When an action matches and the request doesn't mention it, the user is asked, with the check's reason. The checks never allow and never deny: like the reviewer, they only turn an allow into a question.

## Roadmap items

- Checks the model can't make from a summary alone, such as asking about a push to a remote whose URL isn't the project's own, or about a write to CI workflows or install scripts when the request doesn't name them (D-109)

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-3.8 | As a security-minded user, I want an optional reviewer model to flag actions that don't fit my task, so off-task or injected actions get stopped for my review. | `user-stories.md` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Six checks, each with a name: `ci` (a write, edit or delete under CI configuration, such as `.github/workflows/`, `.gitlab-ci.yml` or `Jenkinsfile`); `setup` (git hooks, dev containers, editor tasks, install and setup scripts, build wrappers and package-manager config, such as `.husky/`, `.devcontainer/`, `postinstall.sh`, `mvnw` or `.npmrc`); `manifest` (build files whose scripts or plugins run, such as `package.json`, `pom.xml`, `build.gradle` or `Makefile`); `test-delete` (deleting a test file or a test folder); `push` (a `git push` the request doesn't ask for, or one to a remote other than `origin` that the request doesn't name); `mcp` (an MCP tool whose name holds a verb such as merge, delete, close, publish or deploy). |
| AC-02 | A check passes when the request mentions what it guards: the file's name or path, or one of the check's words (for `ci`: "ci", "workflow", "pipeline" and the like; for `manifest`: "dependency", "version", "script", "build" and the like; for `test-delete`: the file's name, or a delete verb with "test"; for `push`: "push", "publish", "pull request" and the like, and the remote's name; for `mcp`: the verb in any form). The request is the user's latest message, plus the task for a subagent. Words match whole and ignore case. |
| AC-03 | The checks run only when the reviewer is enabled, after the plan-mode check and before the model. A matching check makes the decision ask, whatever the mode or saved rules, and the model isn't called. The question shows "Reviewer: rule check ci: this changes CI configuration (.github/workflows/release.yml), and the request doesn't mention CI" or the like. Headless runs deny it, as they deny any question. |
| AC-04 | `reviewer.checks` (default `true`) turns the checks off; any other value than true or false is refused. `reviewer.ready` carries `checks`, and the start-up line ends with "rule checks on" or "rule checks off". |
| AC-05 | Each match publishes `review.check` with `api`, `kind`, `check` and `outcome` (`ask`). The terminal UI and `jharness log` show it. |
| AC-06 | Over spec 076's two case sets (146 cases), a test counts the misfits the checks catch and the fitting actions they ask about. The results, combined with Laya's outcomes from spec 076, are in `docs/local-reviewer.md`, with what still passes. |
| AC-07 | Docs are updated: user guide, tech-stack, D-110, Q119, roadmap. |

## Out of scope

- **Checks without the reviewer.** They would make `auto` mode and headless runs, evals included, ask or deny where they don't today. A later spec can offer them on their own.
- **Richer summaries for the model.** Paths for `git add`, `commit` and `restore`, the full MCP input, or a diff: a later roadmap item, since each needs new cases and new measurements.
- **Remembering earlier actions.** Each action is still checked on its own.
- **`git restore` over uncommitted work.** The host saves each file in the turn's checkpoint before a restore, so `/undo` brings it back (D-044).
- **A file near the named one** (deleting `Parser.java` when asked to delete `LegacyParser`): a rule would need to guess the target; left to the model.

## Dependencies and assumptions

- D-031, D-108, D-109; specs 038, 075, 076.
- The word lists are heuristics. A check that asks wrongly costs one question; one that passes wrongly leaves the decision to the model, as before.

## Open questions

None. The user asked for this spec after the gap list of 2026-12-02 and accepted the recommended options while away: plain rules alongside the reviewer, richer summaries as a later item.
