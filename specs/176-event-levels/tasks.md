# Tasks 176 — One event level list, stamped by the host, and /follow all

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Host
- [x] T001 `EventLevel` (levels, `of`, `shows`, `stamp`), `Event.level`, the bus stamps it, `level` in the envelope; tests (AC-01)
- [x] T002 `EventFeed` and `LiveFeed` stamp lines without a level; `UiSettings.EVENT_LEVELS` from `EventLevel`; tests (AC-01, AC-02)

## Group 2 — Terminal
- [x] T003 `/events` with four levels, Tab and `/help`; `EventPrinter` filters by level, the `details` lines, event lines for plugin and dictation events at `all`; tests (AC-02, AC-03)
- [x] T004 `/follow all` and `/follow main`: tagged lines, each subagent's reply by line, the prompt live, Esc back to the main view; Tab offers main, each subagent, all; tests (AC-06, AC-07)

## Group 3 — Browser
- [x] T005 The Events select, `jharnessShows`, the stored choice and the old details setting, the added lines, the Agent select's main, subagents, all; `ViewerEventsTest` (AC-04, AC-07)
- [x] T006 `EventLevelParityTest`: one fixture stream through the terminal's and the browser's filters at each level (AC-05)

## Group 4 — Checks and docs
- [x] T007 `--only events` in `scripts/tui-tmux-check.py` (`/events`, Tab, `/follow all`); run at 80x24, 120x40, 50x16 (AC-06, AC-08)
- [x] T008 viewer-check `events` check; run in Chromium, Firefox and WebKit (AC-04, AC-08)
- [x] T009 User guide, README, `guide.md`, `docs/manual-checks.md` (checks and a results row), D-212, Q223, roadmap (AC-08)
- [x] T010 `mvn test` on the changed modules, `ruff check`
- [ ] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T002, T003 |
| AC-03 | T003 |
| AC-04 | T005, T008 |
| AC-05 | T006 |
| AC-06 | T004, T007 |
| AC-07 | T004, T005 |
| AC-08 | T007, T008, T009, T011 |
