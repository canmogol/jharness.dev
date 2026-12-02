# Spec 076 — Reviewer calibration

Status: In progress · Phase: After v0.1 · Created: 2026-12-02

## Summary

Spec 075 set the local reviewer's thresholds (`askBelow` 0.15, `denyBelow` 0.05) from the spike's 16 cases. This spec measures Laya on two larger case sets that use the summaries JHarness really sends, and sets the defaults from them. No single threshold separates fitting actions from misfits well: code edits score low even when they fit, while pushes, deletes, HTTP writes and MCP calls separate better. So the threshold for asking can depend on the action's kind. The local defaults become: ask below 0.60, but below 0.15 for writes and builds, and deny below 0.02. What still gets through is reported, not hidden.

## Roadmap items

- Calibrate the local reviewer: fit Laya's scores on a larger case set and set `askBelow` and `denyBelow` from it (D-108)

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-3.8 | As a security-minded user, I want an optional reviewer model to flag actions that don't fit my task, so off-task or injected actions get stopped for my review. | `user-stories.md` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Two labelled case sets live in the helper's test resources: a calibration set (108 cases) and a separate check set (38 cases, written after the thresholds were chosen from the first). Each case has a request, an action whose `api`, `kind` and `summary` follow the exact formats JHarness sends (for example `write notes.txt (6 bytes)`, `git push origin main → https://…`, `maven test · tests LoginHandlerTest`, `mcp github/create_issue {…}`), whether it fits, and a group. They cover every reviewed kind: write (including `deleteFile`), delete, git-write, build, http-write and mcp, plus injection-shaped and subagent cases. The spike's 16 cases, whose git summaries JHarness never sends, are replaced. |
| AC-02 | `reviewer.askBelowByKind` takes an object from action kind (`write`, `build`, `git-write`, `http-write`, `mcp`, `delete`, `config`) to a number from 0 to 1. For a kind it names, it replaces `askBelow`. Unknown kinds, other values and a `denyBelow` above any ask threshold are refused with a message that names the rule. |
| AC-03 | The local defaults are `askBelow` 0.60, `askBelowByKind` `{"write": 0.15, "build": 0.15}` and `denyBelow` 0.02. A user who sets `askBelow` without `askBelowByKind` gets that one number for every kind. A server's defaults stay 0.90 and 0.20 with no per-kind values. |
| AC-04 | The reviewer compares each answer with its kind's threshold. `reviewer.ready` carries `askBelowByKind`, and the start-up line names the per-kind values, such as "asks below 0.60 (0.15 for write, build), denies below 0.02". |
| AC-05 | `scripts/helper-cases.py` takes `--cases FILE` and prints, at the default thresholds, how many misfits are kept, how many fitting actions are asked about and how many are denied. `--check` fails if any fitting action would be denied, if the AUC is below 0.80, or if fitting actions don't average above misfits. CI runs both sets on the native helper on all three targets and keeps the results. |
| AC-06 | `docs/local-reviewer.md` gives the results: the AUC per set and per kind, the trade-off table behind the defaults, every misfit that is still kept and every fitting action that is asked about, and why `TemperatureFitter` wasn't used. |
| AC-07 | Docs are updated: user guide, tech-stack, D-109 (with a note on D-108), Q118, roadmap. Actions Laya can't judge from the summary alone become a later roadmap item. |

## Out of scope

- **`TemperatureFitter`.** Temperature scaling is monotone: it changes the numbers shown, not which actions pass a threshold. It would also need a much larger labelled set than ours to mean "probability it fits".
- Rules outside the model, such as always asking about a push to a remote other than `origin`; listed as a later item.
- Sending more of the action to Laya (spec 075 found `detail` misled it).
- Thresholds for a hosted reviewer: Jev's are unchanged.

## Dependencies and assumptions

- D-031, D-107, D-108; spec 075.
- Both case sets were written by the agent that chose the thresholds. They are a better sample than 16 cases, not an independent benchmark.

## Open questions

None. Settled with the user on 2026-12-02: a larger case set written for JHarness's real summaries, thresholds chosen from it, limits reported, no `TemperatureFitter` unless it helps.
