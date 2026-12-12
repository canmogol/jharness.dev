# Plan 143 — Reviewer timing and /reviewer

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- `DecisionReviewer.review` serializes the request once, times `send` and publishes `durationMs` (less the wait), `inputChars` (the JSON text's length) and `waitedMs` when above 0. `send` takes the JSON text and a `LongConsumer` for the wait. `durationMs` already existed but counted from before the rule checks; it now starts at the send.
- `LocalReviewer.Link` gains a default `ask(line, timeout, waitedMs)`; `ModelHelper.ask(line, timeout, waitedMs)` measures from its entry to the request's write (the monitor that keeps requests one at a time, and the load wait) and reports it in a `finally`. `Session` passes it through.
- `SystemOneReviewer` has no queue; it reports no wait.
- `EventTypes` requires `durationMs` and `inputChars` in both events and `rssMb` in `reviewer.helper.started` (always sent). `LogFormat` lists the three fields.
- `ReviewerStatus` (jharness-cli) is pure: events in, lines out. `/reviewer` reads the session log as `/usage` does; with `Session.describeReviewer()` null it prints the off line.
- No browser change (see the spec's out of scope).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Host-measured fields; `/reviewer` only reads the log | Yes |
| III Untrusted | No sandbox or limit change; the timeout and load wait are unchanged | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network; `/reviewer` sends nothing | Yes |
| VI Strings | Numbers in host events; nothing crosses the isolate | Yes |
| VII Safe by default | Printed text goes through `TerminalSafe.escape` | Yes |
| VIII Events | `review.verdict` and `review.failed` gain fields, host-stamped as before | Yes |
| IX Native first | No reflection or resources; the native binary runs `tui-tmux-check.py` | Yes |
| X Tested | `LocalReviewerTest`, `SystemOneReviewerTest`, `ModelHelperTest`, `ReviewerStatusTest`, `TuiTest`, `tui-tmux-check.py` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Timing | `jharness-net/.../review/DecisionReviewer.java`, `LocalReviewer.java`, `SystemOneReviewer.java`; `jharness-process/.../ModelHelper.java`; `jharness-agent/.../Session.java` |
| Events | `jharness-events/.../EventTypes.java`; `jharness-cli/.../LogFormat.java` |
| Command | `jharness-cli/.../ReviewerStatus.java`, `TuiCommands.java`, `CommandRouter.java`, `Tui.java` (help, completion) |
| Tests | `LocalReviewerTest`, `SystemOneReviewerTest` (jharness-net); `ModelHelperTest` (jharness-process); `ReviewerStatusTest`, `TuiTest` (jharness-cli); `scripts/tui-tmux-check.py` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, the agent guide (`jharness-agent/.../guide.md`) and `README.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `tui-tmux-check.py` and `viewer-check.mjs` on the native binary on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| `durationMs` changes meaning in new logs (no rule-check time, no wait) | The rule checks take microseconds; the wait now has its own field |
| A tight timing assertion flakes on a slow runner | Tests check lower bounds and wide upper bounds |
