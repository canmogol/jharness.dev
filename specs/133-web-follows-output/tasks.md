# Tasks 133 — Browser view follows the conversation

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `ViewerFollowTest`: the follow rule, one ResizeObserver and one instant scroll a frame, the reader's keys and wheel, the jump button, theme roles and the CSP (AC-01 to AC-07)
- [x] T002 [P] `ReplayProviderTest`: `deltaMs` paces the lines, is capped, and a cancel ends the wait (AC-08)
- [x] T003 `viewer-check.mjs`: a live session streaming long replies; following on the control and watch links, wide and narrow; wheel and PageUp stop it; the jump button by keyboard and End resume it; screenshots in Dracula and Solarized Light (AC-01 to AC-07, AC-09)

## Group 2 — Replay
- [x] T004 `deltaMs` and `cancel()` in `ReplayProvider` (AC-08)

## Group 3 — Browser view
- [x] T005 `jharnessFollowing`, the ResizeObserver pin, the reader's intent and `arrived()` in `app.js`; `#jump` in `index.html`; its styles in `app.css` (AC-01 to AC-07)

## Group 4 — Docs
- [x] T006 User guide, release test, manual checks, D-168, Q179, roadmap (AC-09)

## Group 5 — Check
- [x] T007 `mvn -o verify`; `viewer-check.mjs` in Chromium, Firefox and WebKit; `tui-tmux-check.py` (AC-09)
- [ ] T008 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T005 |
| AC-02 | T001, T003, T005 |
| AC-03 | T001, T003, T005 |
| AC-04 | T001, T003, T005 |
| AC-05 | T001, T005 |
| AC-06 | T001, T003, T005 |
| AC-07 | T001, T003, T005 |
| AC-08 | T002, T004 |
| AC-09 | T003, T006, T007, T008 |
