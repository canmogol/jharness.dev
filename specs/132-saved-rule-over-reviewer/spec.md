# Spec 132 — A saved project rule answers before the reviewer

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

With the action reviewer on, an "always for this project" answer to the reviewer's question saved a rule that never took effect: the reviewer ran first and its question went straight to the user, and in `auto` mode the saved rules were never read. Now a saved rule answers before the reviewer's model, in every mode. The rule checks (D-110), CONFIG questions (spec 069) and plan mode are unchanged.

## Roadmap items

- An "always for this project" answer to the action reviewer's question takes effect: a saved rule answers before the reviewer's model in every mode; rule checks still ask (D-166, spec 132)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I answer "always for this project" to the reviewer's question, the same change doesn't ask again | User report, 2026-12-10: Laya scored an edit to `docs/DESIGN.md` 0.07 in `auto` mode; "a" was answered, and the next edit asked again |

## Order of `PermissionEngine.decide`

| Step | Before | After |
| --- | --- | --- |
| 1 | Reads allowed | Same |
| 2 | Plan mode denies | Same |
| 3 | Reviewer: rule checks, then the model (keep, ask, deny) | A saved rule covers it (not CONFIG): rule checks only; a match asks, else allowed as "saved project rule" with `review.skipped`. Otherwise as before |
| 4 | CONFIG asks | Same |
| 5 | Mode (`auto` allows, `accept-edits` allows writes) | Same |
| 6 | Saved rule allows, else asks | Same |

"Covers" is `ProjectRules.allows` as today: the exact path for a write or delete, both paths for a move, the git operation, `<tool> <op>`, `<server>/<tool>`, `<METHOD> <host>`.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With the reviewer on and a saved rule covering the operation, `ask`, `accept-edits` and `auto` allow it as "saved project rule" without asking the user and without calling the reviewer's model, whether the model would ask or deny. |
| AC-02 | That skip emits `review.skipped` (`api`, `kind`, `reason: "saved project rule"`) with the calling agent; `jharness log` prints it and the TUI shows a dim step line. |
| AC-03 | An operation the saved rules don't cover goes to the reviewer as before (asks, denies or keeps). |
| AC-04 | The rule checks still run for a covered operation and still ask (`review.check`), in every mode; `ActionReviewer.checks` runs them without the model. |
| AC-05 | CONFIG operations ask in every mode but plan whatever the saved rules; plan mode refuses before the reviewer. |
| AC-06 | Answering "always" to a reviewer's question saves the rule, and the next identical operation in the same session passes without a question or a model call. |
| AC-07 | Without a reviewer nothing changes: `auto` allows, `ask` and `accept-edits` use the saved rule; no `review.skipped`. |
| AC-08 | Tests: `SavedRuleOverReviewerTest`, `ReviewerGateTest`, `LocalReviewerTest`, `ReviewerSessionTest`, `LogFormatTest`. The user guide, `docs/local-reviewer.md`, D-166 (and D-031's note), Q177 and the roadmap say so. |

## Out of scope

- A way to save a rule that skips the rule checks too.
- Wider rules (folders, globs) for "always".
- Changes to what the browser view shows: it already shows the decision's reason, "saved project rule", under **details**.

## Dependencies and assumptions

- The reviewer (spec 038, D-031), its rule checks (spec 077, D-110), saved rules (D-040), CONFIG questions (spec 069).

## Open questions

None.
