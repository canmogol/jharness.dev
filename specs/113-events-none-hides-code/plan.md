# Plan 113 — `/events none` shows only the replies

Spec: `spec.md` · Status: Draft · Created: 2026-12-08

## Approach

- `Styler.replyLine` styles a streamed reply line as `line` does, and returns null for a line to hide: with `hideRunCode` on, every line of a `js` or `javascript` block, fences included, and a blank line after another. The block still goes through `line`, so it is numbered and kept for `/copy`.
- `Tui.stream` and `flushPending` print through `replyLine`. `Tui.events(level)` sets the level and turns hiding on at `none`; startup and `/events` use it.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | Display only; the session log keeps everything; approval questions still show the action they ask about | Yes |
| VIII Events | No new action; emits none | Yes |
| IX Native first | Checked in the native binary | Yes |
| X Tested | `StylerTest.hiddenRunCode`, `TuiTest.eventLevels` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Hiding reply lines | `jharness-cli/.../Styler.java` |
| Level and printing | `jharness-cli/.../Tui.java`, `CommandRouter.java` |

## Checks

- [x] `StylerTest`, `TuiTest` and the CLI tests pass
- [ ] The native binary at `/events none` on the VPS and the Mac
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A `js` example meant for the user is hidden | It runs anyway (`JsBlocks`), so it is the agent's code; `/copy N` and `/events steps` show it |
| An approval question about code the user can't see | A question names the action it asks about (spec 067), whatever the level |
