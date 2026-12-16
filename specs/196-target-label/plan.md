# Plan 196 — The message box names a custom agent as the Agent select does

Spec: `spec.md` · Status: Done · Created: 2026-12-15

## Approach

- `app.js`: add `jharnessAgentLabel`, `jharnessTargetChoices` and `jharnessMessageHint` at the top level; `jharnessAgentChoices` and `jharnessTodoGroups` call the label; `options` takes `{ value, label }` pairs; the control panel keeps the To choices in `targets` for the placeholder.
- `Talking.java`: `talkingLabel()` for the three lines that named the talked-to subagent by `sub-N`.
- Tests: `ViewerTargetTest` runs the new functions in GraalJS; `ViewerEventsTest` and `ViewerMenuSectionsTest` load the label; `TuiTest` checks `/switch main`'s line for a named subagent.
- `scripts/viewer-check.mjs`: a `target` check on a live session with a custom agent's subagent.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Page and terminal text only | Yes |
| II Host owns side effects | No new action; the page sends the same value | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit touched; labels are set with `textContent` only | Yes |
| VIII Events | No new action, so no new event | Yes |
| IX Native first | No library added | Yes |
| X Tested | GraalJS unit tests, a TUI test, the browser check on Linux and macOS | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Page | `jharness-web/src/main/resources/dev/jharness/web/app.js` |
| Terminal | `jharness-cli/src/main/java/dev/jharness/cli/Talking.java` |
| Tests | `ViewerTargetTest`, `ViewerEventsTest`, `ViewerMenuSectionsTest`, `TuiTest` |
| Browser check | `scripts/viewer-check.mjs` (`target`) |
| Docs | `docs/manual-checks.md`, `docs/user-guide.md`, `product/roadmap.md` |

## Checks

- [x] `mvn verify` for `jharness-cli` with `-am`
- [x] `node scripts/viewer-check.mjs` on Linux: chromium, firefox, webkit
- [x] `node scripts/viewer-check.mjs` on macOS arm64: webkit, chromium, firefox
- [x] CI green

| Run, 2026-12-15 | Result |
| --- | --- |
| Viewer check, macOS arm64 (WebKit 27.2, Chromium 159) | Every check passes on both, `target` included; the box reads `To adversarial-reviewer (sub-1)` and `Message adversarial-reviewer (sub-1) (⌘+Enter sends)`. Safari didn't start (safaridriver timed out connecting: the Mac's remote automation setting), so its viewer check didn't run |
| Viewer check, Linux x86-64 (Chromium 159, Firefox 159, WebKit 27.2) | `target` and every other check pass on all three but `follow` on WebKit (the watch link's PageUp left the page at the bottom), a scrolling check this spec doesn't touch |
| `mvn verify`, `jharness-cli` with `-am`, after merging master (2026-12-16) | Passes: 471 tests in `jharness-cli` |
| Viewer check after merging master, Linux x86-64 (Chromium, Firefox, WebKit) | Every check passes on all three, `follow` on WebKit included |
| Viewer check after merging master, macOS arm64 (WebKit, Chromium, Firefox) | Every check passes on all three |
| Review fixes R1 and R2 | `mvn verify` for `jharness-cli` with `-am` passes; `target` and `agents` pass on Linux in Chromium, Firefox and WebKit |

## Risks

| Risk | Response |
| --- | --- |
| The label changes what is sent | Values are set apart from labels; `ViewerTargetTest` checks them and that sending reads `toSel.value` |
| A custom agent's name is markup | Options are built with `textContent` (`el`), as before |
