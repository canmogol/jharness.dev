# Plan 133 — Browser view follows the conversation

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `app.js`: a top-level `jharnessFollowing(following, y, lastY, gap)` decides after each scroll event: at the bottom it follows; a move up stops it; a move down that ends within 40 px resumes it. Content that grows doesn't move the page, and the page's own scrolls only go down, so neither stops it.
- One `ResizeObserver` on `.content` (the log, the note and the message box) calls `pin()` after layout and before paint; a window resize calls it too. `pin()` scrolls with `behavior: "auto"` when following and not at the bottom, at most once a frame; a second change in the same frame is caught up in the next. `add()` no longer scrolls; it and `setReply` only call `arrived()`, which shows the jump button when not following.
- The reader's intent counts before the scroll it causes: a wheel up, a touch moving down, PageUp, ArrowUp, Home or Shift+Space (outside fields, and not keys the menu's edge took) stop following; End resumes it.
- `index.html`: `#jump`, a sticky zero-height bar after the log holding `#jumpBtn`; `app.css` places it above the message box with `--footer`, set through the CSSOM from the footer's height, and styles it from the theme's roles.
- `ReplayProvider`: an optional `deltaMs` on a recording line waits between streamed lines (capped at 1000 ms); `cancel()` ends the wait with `model.error`, as a real stream's cancel does.
- Tests: `ViewerFollowTest` runs `jharnessFollowing` in GraalJS and checks the wiring, the button and the styles; `ReplayProviderTest` the pacing and its cancel; `viewer-check.mjs` a live session in tmux whose replies stream a line every 25 ms, on the control link (1100 px, menu beside) and the watch link (800 px, menu over the page).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; resource files and one class change | Yes |
| II Host owns side effects | Nothing new runs on the host | Yes |
| III Untrusted | No sandbox change | Yes |
| IV No shell | No process (the manual check runs tmux and browsers, as the other checks do) | Yes |
| V Proxy | No network | Yes |
| VI Strings | No isolate boundary change | Yes |
| VII Safe by default | No markup from strings; CSP unchanged: the footer height is a custom property set through the CSSOM | Yes |
| VIII Events | No new action or event; a cancelled paced replay emits `model.error`, as replay's other failures do | Yes |
| IX Native first | Resources already registered; native build checked | Yes |
| X Tested | `ViewerFollowTest`, `ReplayProviderTest`, `viewer-check.mjs` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Follow and jump | `jharness-web/src/main/resources/dev/jharness/web/app.js`, `index.html`, `app.css` |
| Paced replay | `jharness-llm/.../ReplayProvider.java` |
| Tests | `ViewerFollowTest` (jharness-cli), `ReplayProviderTest` (jharness-llm), `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/manual-checks.md`, `docs/release-test.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `viewer-check.mjs` in Chromium, Firefox and WebKit on Linux, the jump button looked at in Dracula and Solarized Light
- [x] `tui-tmux-check.py` on Linux
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A pin mistaken for the reader scrolling up, so the page stops following (the old `atBottom` bug) | Only a move up stops it; growth and the page's own scrolls never move it up |
| A pin fights a slow wheel or a smooth key scroll | The wheel and keys stop following before their scroll starts |
| A pin's scroll event, sent late, arrives at the bottom after the reader's wheel or key and resumes following (seen once in WebKit) | Scroll events still at the spot where the reader acted are ignored until the page moves |
| End during a fast stream lands short of the new bottom | End resumes following itself |
| Replay is shared by agents, so a cancel ends whichever paced reply runs | Only paced recordings wait; tests and checks use them for one agent |
