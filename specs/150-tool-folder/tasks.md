# Tasks 150 — Build tools run in a folder of the project

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Format and runs
- [x] T001 `folder` in `ToolDefinition`: parse, checks, `describe()` (AC-01, AC-02)
- [x] T002 `BuildOperations`: working folder resolution and refusals, deny list from the session (AC-03)
- [x] T003 Runs, summary, detail and folder fields follow the folder (AC-04, AC-07)
- [x] T004 Wrapper lookup up to the root, checksum beside it (AC-05)
- [x] T005 package.json, requirements and `.yarnrc.yml` checks in the folder (AC-06)
- [x] T006 `process.started` `cwd` relative to the workspace (AC-07)

## Group 2 — Definitions and prompt
- [x] T007 [P] `folder` in the ten shipped definitions (AC-02)
- [x] T008 [P] System prompt tools section and `api.d.ts` (AC-02)
- [x] T009 [P] The guide's network rules line (AC-10)

## Group 3 — Tests
- [x] T010 `ToolFolderTest` (AC-01 to AC-07)
- [x] T011 `BackgroundProcessesTest`: foreground and background runs in a folder, `cwd` events (AC-07)
- [x] T012 `BuildToolsTest`: Go and npm in subfolders; three apps in one session; CI's native Go case (AC-08, AC-09)

## Group 4 — Docs and checks
- [x] T013 User guide, tool definition reference, D-185, Q196, roadmap (AC-10)
- [x] T014 `mvn -o verify -DskipNative`; `tui-tmux-check.py` and `viewer-check.mjs` on the native binary (AC-02, AC-08)
- [x] T015 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T010 |
| AC-02 | T001, T007, T008, T010, T014 |
| AC-03 | T002, T010 |
| AC-04 | T003, T010 |
| AC-05 | T004, T010 |
| AC-06 | T005, T010 |
| AC-07 | T003, T006, T010, T011 |
| AC-08 | T012, T014 |
| AC-09 | T012 |
| AC-10 | T009, T013 |
