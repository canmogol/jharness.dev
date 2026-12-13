# Tasks 171 — Friendly model errors, retries and stops

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Provider and loop
- [x] T001 `server`, `profile`, `reason`, `attempts`, `fromServer` on the model events; `retrying()` and `abandonRetry()` (AC-01, AC-04)
- [x] T002 `ModelTrouble` wording per cause, with tests (AC-01)
- [x] T003 `TurnStop` and the loop: notice on `turn.completed`, message taken back, partial reply kept, a switch during a retry wait continues the turn; tests (AC-03, AC-04, AC-05)

## Group 2 — Terminal and browser
- [x] T004 Retry in the waiting line; a line per retry without it; `-p` on stderr; tests (AC-02)
- [x] T005 The final failure and stop notices in the terminal; the message in the history; tests (AC-03, AC-05)
- [x] T006 `/model` during a retry wait and queued; the other waiting commands' wording, terminal and browser; tests (AC-04)
- [x] T007 The browser's timeline shows the notice (AC-05)

## Group 3 — Checks and docs
- [x] T008 `--only model-errors` in `scripts/tui-tmux-check.py` with a fake 502 server; run at 80x24, 120x40, 50x16 (AC-06)
- [x] T009 `docs/user-guide.md`, `docs/manual-checks.md`, D-207, Q218, roadmap (AC-06)
- [ ] T010 `mvn test` on the changed modules, `ruff check`
- [ ] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T004 |
| AC-03 | T003, T005 |
| AC-04 | T001, T003, T006 |
| AC-05 | T003, T005, T007 |
| AC-06 | T008, T009, T011 |
