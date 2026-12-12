# Plan 153 — Shorter reviewer input, no timeout cascade, a sandbox without the project

Spec: `spec.md` · Status: Draft · Created: 2026-12-12

## Approach

- `DecisionReviewer.requestTexts(main, task)`: the hook for the request text; a server keeps `cut(…, 8,000)`. The `turn.started` subscriber skips `auto: true`.
- `LocalReviewer`: `requestTexts` splits the budget (`Link.requestChars()`, clamped to `FLOOR_CHARS` 200 … `CEILING_CHARS` 1,000, the floor before calibration) and `shorten(s, max)` keeps the start and end around the mark. `ReviewSummary.MAX_CHARS` 300.
- `ReviewBudget` (jharness-process): `of(shortMs, longMs)` → `chars`, `reached`, `fixedMs`, with `t(n) = a + k·n^1.5`; `TARGET_MS` 3,000, `FLOOR`, `CEILING`, `SHORT_CHARS` 30, `LONG_CHARS` 400.
- `ModelHelper`: `exchange` (write one request, wait for its id) shared by reviews and calibration; `pending` reviews, and calibration steps that wait until none is pending; `budget()`; `restartAfterTimeout` (close the old process, `reviewer.helper.restarted`, launch; `skipCalibration` when the calibration itself timed out); `restartsAfterStop` replaces the launch count for `MAX_RESTARTS`; `stopped` reads `Ending.of(live)` (exit code, signal, `lastLines`) and closes the record.
- `ProcessRunner.Live`: `awaitExit(timeout)` (waits for the process and its stderr reader) and a `close()` that records `process.completed` once.
- `ChildSandbox.Grants.noWorkspace` / `withoutWorkspace()`; `hidesWorkspace(policy, grants, argv, cwd)`; bubblewrap: no workspace bind, `--tmpfs WS --remount-ro WS` when hidden; Seatbelt: no workspace write rule, `deny file-read*` when hidden. `ModelHelper.grants` uses it.
- `Session`: the link's `requestChars()` from `ModelHelper.budget()`. `EventTypes`: `reviewer.helper.restarted`, `reviewer.helper.calibrated`.
- `ReviewerStatus`: `Input:`, `Last stop:`, restarts, timeouts apart from times, failure outcomes, the hint.
- `scripts/helper-cases.py --shorten N`, the same cut (a test compares them); `long-cases.json` (24 cases) here.
- Docs: user guide (reviewer section, `timeoutMs` range, the helper's sandbox), `docs/local-reviewer.md`, D-189, Q200, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; the helper binary is unchanged | Yes |
| II Host owns side effects | The host restarts the helper and sizes its input; nothing new for the agent | Yes |
| III Untrusted | No isolate change; no `api` method | Yes |
| IV No shell | The helper still starts through `ProcessRunner` with typed arguments | Yes |
| V Proxy | No network; the helper still has none | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | A failing review still asks or denies; the timeout stays a limit (500–60,000); the helper loses write access to the project, and read access when nothing it needs is there; the shortened input only makes reviews faster, rule checks still read the whole request | Yes |
| VIII Events | `reviewer.helper.restarted` and `reviewer.helper.calibrated`, host-stamped; `reviewer.helper.failed` gains fields | Yes |
| IX Native first | No new library or reflection | Yes |
| X Tested | Regression tests first for the cascade, the stop record, auto turns and the sandbox; deterministic budget and ordering tests; accuracy runs on the native helper | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Input | `jharness-net/.../review/DecisionReviewer.java`, `LocalReviewer.java`, `ReviewSummary.java` |
| Helper | `jharness-process/.../ModelHelper.java`, `ReviewBudget.java`, `ProcessRunner.java`, `ChildSandbox.java` |
| Wiring | `jharness-agent/.../Session.java`, `jharness-events/.../EventTypes.java` |
| Status | `jharness-cli/.../ReviewerStatus.java` |
| Tests | `ModelHelperTest`, `ReviewBudgetTest`, `ChildSandboxTest` (jharness-process); `LocalReviewerTest`, `SystemOneReviewerTest`, `ReviewSummaryTest` (jharness-net); `ReviewerStatusTest` (jharness-cli) |
| Measurements | `scripts/helper-cases.py`, `specs/153-reviewer-input-and-timeouts/long-cases.json`, `accuracy-rule.md` |
| Docs | `docs/user-guide.md`, `docs/local-reviewer.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] JVM tests of jharness-events, -net, -process, -agent, -cli, again after merging master
- [x] The cascade with the real helper, ProcessRunner and bubblewrap (a scratch harness), before and after
- [x] `helper-cases.py` on the native helper: the long cases whole, at 200, 500 and 1,000; the three sets at 200
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Laya judges a long request by its start and end only; a telling sentence in the middle is lost | Measured with long cases; rule checks still read the whole request; the hosted reviewer gets it whole |
| On x86-64 even the floor is over 3 s | The floor stays (200); `/reviewer` says the target isn't reached; the timeout still bounds it |
| A restart per timeout on a very slow machine | Each costs a reload (about 7 CPU-s) instead of a cascade of failures; the reload overlaps the user's answer to the question the timeout asked |
| Calibration adds CPU after each load | Two short requests (about 4 and 9 CPU-s here), only while no review waits |
| A workspace that holds the helper (a source build run there) | Then it stays readable, still not writable |
