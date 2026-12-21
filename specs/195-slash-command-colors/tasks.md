# Tasks 195 — Colors in the slash commands' output

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-21

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `Styler.warn` and `Styler.plain`; `CommandStyle` with the line builders (AC-01, AC-04)
- [x] T002 `/help`, `/context`, `/model`, `/events`, `/thinking` through `CommandStyle` (AC-01, AC-02)
- [x] T003 `/diff` through `Styler.diff`; `/clear`, `/compact`, `/undo`, `/rewind` by outcome (AC-01, AC-03)
- [x] T004 `/mode`, `/todos`, `/stop`, `/close`, the busy and waits-for-the-turn lines, unknown subagent names (AC-01)

## Group 2 — Tests
- [x] T005 `SlashCommandColorsTest`: a test per command on a live xterm in Dracula 24-bit (AC-05, AC-02, AC-03)
- [x] T006 [P] Color off: every command with `NO_COLOR`, no color and the same words; the builders return the plain lines (AC-04, AC-05)
- [x] T007 [P] Nearly full at D-077's window threshold, not at a price tier; undo outcomes (AC-02)
- [x] T008 The existing `jharness-cli` tests pass (AC-04)

## Group 3 — Docs and checks
- [x] T009 User guide: the roles of a command's output (AC-06)
- [x] T010 Roadmap row ticked (AC-01)
- [ ] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004, T010 |
| AC-02 | T002, T005, T007 |
| AC-03 | T003, T005 |
| AC-04 | T001, T006, T008 |
| AC-05 | T005, T006 |
| AC-06 | T009 |
