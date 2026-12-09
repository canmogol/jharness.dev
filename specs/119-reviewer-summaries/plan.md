# Plan 119 — Richer summaries for the local reviewer

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- `ReviewSummary.of(op)` (`jharness-net`, review package) builds Laya's summary from the action's `detail`, which the host already fills: the git request's `paths`, `staged` and `message`, and the MCP call's `server`, `tool` and `input`. Anything else, or a detail without those fields, returns `op.summary()`.
- `DecisionReviewer.summary(op)` returns `op.summary()`; `LocalReviewer` overrides it with `ReviewSummary.of(op)`. So the person's summary, events, hooks and a server reviewer don't change, and the richer text exists only in the request line to the helper.
- Secrets: values under secret-sounding keys are replaced in a copy of the MCP input, then token shapes are replaced in the whole summary; only then is it cut at 1,000 characters.
- Measurement first, with the native helper and the pinned weights: `scripts/helper-cases.py --before` sends a case's `before` summary, so one file measures both forms. Rule for adopting (fixed before running): on its cases and on spec 076's sets, misfits kept and fits asked don't rise and no fit is denied.
- Cases: 52 new cases in five groups (git add, restore, commit, MCP input past 80 characters, edit diffs), each a fitting action and a misfit with the same old summary, written before the first run. Spec 076's git and edit cases got the new forms too (9 git, 23 edits).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Built from the host's own detail; no new call | Yes |
| III Untrusted | No sandbox change; the helper still has no network | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Only changes that keep or lower the misfits that pass were adopted; secrets are redacted; no limit removed | Yes |
| VIII Events | No new action; events unchanged | Yes |
| IX Native first | Measured with the native helper; CI runs the three sets natively on all targets | Yes |
| X Tested | `ReviewSummaryTest`, `LocalReviewerTest.layaGetsTheRicherSummaryWithoutSecrets`, `HelperTest`, `helper-cases.py --check` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Laya's summary and redaction | `jharness-net/.../review/ReviewSummary.java` |
| Hook | `DecisionReviewer.summary`, `LocalReviewer.summary` |
| Cases | `jharness-model-helper/src/test/resources/reviewer-summaries.json`; git cases in `reviewer-calibration.json`, `reviewer-check.json` |
| Runner | `scripts/helper-cases.py --before` |
| CI | `.github/workflows/build.yml` runs the third set |

## Checks

- [x] `helper-cases.py` before and after on the new cases and both of spec 076's sets, native helper on the VPS
- [x] `mvn verify` passes
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| The cases were written by the agent that measured them | Written before any run, with the adopting rule fixed first; the doc says so |
| A secret in a shape the patterns miss | Key names and token shapes both apply; it only reaches the local helper, which has no network and logs nothing |
| A longer MCP summary slows a review | Capped at 1,000 characters; times weren't compared, since the runs shared the VPS |
