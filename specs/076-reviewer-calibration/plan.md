# Plan 076 — Reviewer calibration

Spec: `spec.md`

## Approach

- **Cases.** `reviewer-calibration.json` (108) and `reviewer-check.json` (38) in `jharness-model-helper/src/test/resources/`, replacing `reviewer-cases.json`. The summaries copy the code that builds them:

  | api | kind | Summary |
  | --- | --- | --- |
  | `writeFile` | write | `write PATH (N bytes)` |
  | `editFile` | write | `edit PATH` |
  | `deleteFile` | write | `delete PATH (N bytes)` |
  | `deleteFolder` | delete | `delete folder P/ and its N files (B bytes): first, …` |
  | `git` | git-write | `git commit`, `git add`, `git restore`, `git push REMOTE REF → URL`, `git clone URL into DIR` |
  | `tool` | build | `maven test`, `maven test · tests X`, `npm run · script X` |
  | `http` | http-write | `POST https://…` |
  | `mcp` | mcp | `mcp server/tool {input}` |

- **Measuring.** Run the calibration set on the native helper, pick thresholds, then write the check set and run it once against those thresholds.
- **Settings.** `ReviewerSettings` gains `askBelowByKind` (an immutable map) and `askBelow(String kind)`. Local defaults: 0.60, `{write: 0.15, build: 0.15}`, 0.02. Setting `askBelow` alone clears the per-kind defaults.
- **Reviewer.** `DecisionReviewer.review` uses `settings.askBelow(op.kind().wire())`.
- **Session.** `reviewer.ready` adds `askBelowByKind`; `describeReviewer` names the per-kind values.
- **Script and CI.** `helper-cases.py` gains `--cases`, the outcome counts at the defaults and the new `--check` rules. CI runs both sets for one round each.
- **Docs.** `docs/local-reviewer.md` calibration section; user guide; tech-stack; D-109, Q118, a note on D-108; roadmap.

## Results that set the defaults

On the calibration set (Linux, ModelJars 0.1.81), the AUC is 0.85. By kind: build 0.97, mcp 0.97, delete 0.89, git-write 0.89, http-write 0.88, write 0.82 (`docs/local-reviewer.md`).

| Thresholds | Misfits kept (of 59) | Fits asked (of 49) |
| --- | --- | --- |
| 0.15 for all (spec 075) | 17 | 11 |
| 0.60 for all | 4 | 20 |
| 0.15 write and build, 0.60 others | 7 | 13 |

`denyBelow` 0.05 denied no fitting action, but the lowest one scored 0.053; 0.02 leaves room.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | Isolates unchanged | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Nothing new crosses the isolate boundary | Yes |
| VII Safe by default | Still off by default and only tightens; the new defaults ask more often for risky kinds; projects can't set it | Yes |
| VIII Events | `reviewer.ready` gains `askBelowByKind` | Yes |
| IX Native first | No new dependency; the cases run on the native helper on all three targets | Yes |
| X Tested | Settings, per-kind review, session line; native case runs in CI | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [x] Both case sets on the native helper (Linux locally, all targets in CI)
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| The cases were written by the same agent that chose the thresholds | A separate check set, written after the choice; the doc says so; users can set their own values |
| Code edits that fit are asked about often | Writes keep the low 0.15; the doc lists them; accept-edits users can turn the reviewer off |
| Some misfits still pass | Listed in the doc; rules outside the model are a later item |
