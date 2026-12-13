# Tasks 165 — Instruction files in subfolders

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Host
- [x] T001 `folders` on `api.call` for file calls, `listFiles`, `grep` and `tool` with `folder`; never a mount (AC-01)
- [x] T002 [P] `folderInstructions` setting; an untrusted project keeps only `false` (AC-07)

## Group 2 — Agent
- [x] T003 `FolderInstructions`: chain of folders, names, path checks, caps, once per agent, files already in the prompt (AC-01, AC-02, AC-03)
- [x] T004 `AgentLoop` appends the files to the step's result and emits `instructions.loaded`; forget on `/clear` and compaction; restore from labels (AC-01, AC-04, AC-05)
- [x] T005 Session and subagents register their loops; off when the setting is false (AC-03, AC-07)

## Group 3 — UI
- [x] T006 [P] TUI dim line and warnings; `/context` line; browser step line; `LogFormat` (AC-05, AC-06)

## Group 4 — Tests, docs and checks
- [x] T007 `FolderInstructionsTest`, `FolderInstructionsSessionTest`, `InstructionsSettingsTest`, `TuiTest` (AC-08)
- [x] T008 User guide, D-201, Q212, roadmap (AC-08)
- [x] T009 `mvn test` on the changed modules
- [x] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T004 |
| AC-02 | T003 |
| AC-03 | T003, T005 |
| AC-04 | T004 |
| AC-05 | T004, T006 |
| AC-06 | T006 |
| AC-07 | T002, T005 |
| AC-08 | T007, T008, T009, T010 |
