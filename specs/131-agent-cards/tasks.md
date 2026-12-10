# Tasks 131 — Agent cards in the browser view

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `BackgroundSubagentTest`: a running agent's latest call, a waiting one's question, a finished one's reply line, safe and short lines (AC-06, AC-07, AC-08)
- [x] T002 [P] `ViewerAgentCardsTest`: elapsed time, order, the card's rows, a pill for every status, textContent and theme roles (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T003 [P] `TuiBrowserControlTest`: a finished agent's row has `reply`, an empty `current` and `durationMs` (AC-06, AC-07)
- [x] T004 `viewer-check.mjs`: a live session with a finished and a waiting subagent; the cards, more, the clock, screenshots in Dracula and Solarized Light (AC-01 to AC-05, AC-10)

## Group 2 — Host
- [x] T005 `current` and `replyLine` in `SubagentRunner`, `Info`, `Session.Subagent`; `current` and `reply` in `BrowserControl` (AC-06, AC-07, AC-08, AC-09)

## Group 3 — Browser view
- [x] T006 The card functions, the panel's cards, the clock and more/less in `app.js`; the card styles in `app.css` (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 4 — Docs
- [x] T007 User guide, manual checks, D-165, Q176, roadmap (AC-10)

## Group 5 — Check
- [x] T008 `mvn -o verify`; `viewer-check.mjs` in Chromium, Firefox and WebKit (AC-10)
- [x] T009 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T004, T006 |
| AC-02 | T002, T004, T006 |
| AC-03 | T002, T004, T006 |
| AC-04 | T002, T004, T006 |
| AC-05 | T002, T004, T006 |
| AC-06 | T001, T003, T005 |
| AC-07 | T001, T003, T005 |
| AC-08 | T001, T005 |
| AC-09 | T005 |
| AC-10 | T004, T007, T008, T009 |
