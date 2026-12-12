# Tasks 144 — AGENTS.md and instruction files per profile

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings
- [x] T001 `instructions` top level and per profile in `ModelProfiles` and `Settings`; shape checks; a trusted project's profile list alone (AC-01, AC-02, AC-03)
- [x] T002 [P] `InstructionsSettingsTest` (AC-01, AC-02, AC-03)

## Group 2 — Files and prompt
- [x] T003 `InstructionFiles`: path checks, caps, missing and refused, `JHARNESS.md` last (AC-01, AC-02, AC-05)
- [x] T004 `SystemPrompt.build` with the files and the user's file after them; the README and "don't outrank" sentences; trims to stay under 25,000 (AC-01, AC-04, AC-05)
- [x] T005 [P] `InstructionFilesTest` (AC-01, AC-02)

## Group 3 — Session, switch and subagents
- [x] T006 Session: the start profile's files, `instructions.loaded`, `switchInstructions` with `AgentLoop.useSystem` and `instructions.changed` (AC-02, AC-06)
- [x] T007 `SubagentRunner`: the files of the profile it runs on (AC-07)
- [x] T008 `InstructionsSessionTest`: order, warnings, switch, subagents (AC-01, AC-02, AC-05, AC-06, AC-07)

## Group 4 — TUI and browser
- [x] T009 Start-up warnings (TUI and headless), `/context`'s line, the switch line; the browser's step line; log fields (AC-02, AC-06)
- [x] T010 `TuiTest.instructionFilesAndTheSwitchLine`; `tui-tmux-check.py` instructions check (AC-08)

## Group 5 — Docs and checks
- [x] T011 User guide, manual checks, D-179, Q190, roadmap (AC-08)
- [x] T012 `mvn -o verify`; native build; `tui-tmux-check.py` and `viewer-check.mjs` on it (AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T004, T005, T008 |
| AC-02 | T001, T002, T003, T005, T006, T008, T009 |
| AC-03 | T001, T002 |
| AC-04 | T004 |
| AC-05 | T003, T004, T008 |
| AC-06 | T006, T008, T009 |
| AC-07 | T007, T008 |
| AC-08 | T010, T011, T012 |
