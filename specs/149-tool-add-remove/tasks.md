# Tasks 149 — Add and remove packages through the build tools

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Definitions
- [x] T001 `add` and `remove` with `package`/`crate`, `version` and `dev` in the npm, pnpm, Yarn, uv and Cargo definitions (AC-01, AC-02, AC-03, AC-04)
- [x] T002 `AddRemoveTest`: good and bad names and versions per ecosystem, argument building, no package runner, approval summary (AC-01, AC-02, AC-03, AC-04, AC-05)

## Group 2 — Approval and prompt
- [x] T003 [P] Joined arguments in `BuildOperations.summary`; rule checks left as they are (AC-05)
- [x] T004 [P] The add and remove line in `SystemPrompt.tools`, and `SystemPromptTest` (AC-09)

## Group 3 — Updating existing users
- [x] T005 `tools-shipped.txt`, the start's update of unedited files and the hint for edited ones, `tools.updates` `updated` (AC-06)
- [x] T006 `ToolDefinitions.update` and `jharness tools update [NAME]` (AC-07)
- [x] T007 `ToolDefinitionTest` and `ToolsFlowTest` cases (AC-06, AC-07)

## Group 4 — Real runs
- [x] T008 `TestProxy` routes; `BuildToolsTest` npm, pnpm, Yarn and uv add and remove (AC-03, AC-04, AC-08)

## Group 5 — Docs and checks
- [x] T009 User guide, tool definition reference, `guide.md`, D-184, Q195, roadmap (AC-10)
- [x] T010 `mvn -o verify -DskipNative`; native build; `tui-tmux-check.py` and `viewer-check.mjs` on the binary (AC-08)
- [ ] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002 |
| AC-02 | T001, T002 |
| AC-03 | T001, T002, T008 |
| AC-04 | T001, T002, T008 |
| AC-05 | T002, T003 |
| AC-06 | T005, T007 |
| AC-07 | T006, T007 |
| AC-08 | T008, T010 |
| AC-09 | T004 |
| AC-10 | T009 |
