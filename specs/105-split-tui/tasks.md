# Tasks 105 — Split Tui.java

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-07

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Baseline
- [x] T001 Save the tmux screens before the split (AC-03)

## Group 2 — Moves (one commit each, `jharness-cli` suite green after each)
- [x] T002 `BrowserControl` to its own file (AC-01, AC-02, AC-04)
- [x] T003 `EventPrinter` (AC-01, AC-02, AC-04)
- [x] T004 `Completion` (AC-01, AC-02, AC-04)
- [x] T005 `TrustQuestions` (AC-01, AC-02, AC-04)
- [x] T006 `TuiScreen` (AC-01, AC-02, AC-04)
- [x] T007 `TuiCommands` (AC-01, AC-02, AC-04)
- [x] T008 `Talking`, `CommandRouter`, `KeyWidgets` (AC-01, AC-02, AC-04)

## Group 3 — Same behaviour
- [x] T009 No file over 1,000 lines; tests unedited (`git diff --stat` on `src/test`) (AC-01, AC-02)
- [x] T010 pty and tmux checks on Linux and macOS; outputs equal the baseline (AC-02, AC-03). 13 of 14 screens equal; the waiting-answered screen shows 1 to 3 stale status rules from run to run, before the split as after (F-10)

## Group 4 — Docs
- [x] T011 D-138, Q149, roadmap (AC-05)
- [ ] T012 CI green (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002–T009 |
| AC-02 | T002–T010, T012 |
| AC-03 | T001, T010 |
| AC-04 | T002–T008 |
| AC-05 | T011 |
