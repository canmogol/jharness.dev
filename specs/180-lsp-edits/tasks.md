# Tasks 180 — Syntax-tree edits through the language servers

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings
- [x] T001 `editFiles`, `editBytes`, `request` in `LanguageServerSettings` with ranges; `LanguageServerSettingsTest` (AC-07)

## Group 2 — Language server side
- [x] T002 `LspConnection`: async requests, replies to server requests, the `applyEdit` hook (AC-05)
- [x] T003 `LspServer`: edit capabilities, server capabilities, sent text, `ensureSynced`, `awaitReady`, `runCommand` with the `applyEdit` window (AC-01, AC-03, AC-05)
- [x] T004 `WorkspaceEdits`: URIs, resource operations, versions and text, ranges, limits, the plan (AC-02, AC-03)
- [x] T005 `CodeEdits`: server lookup and its failures, rename by position or symbol, organize imports, actions and ids, apply, resync (AC-01, AC-03, AC-06)
- [x] T006 [P] `fake_lsp_server.py` rename, code actions, symbols, commands and hostile options; `WorkspaceEditsTest`, `CodeEditsTest` (AC-01–AC-03, AC-05, AC-06)

## Group 3 — Host
- [x] T007 `ApiServices.code`, `HostApi.code`: path checks, question, atomic apply with checkpoints and `file.changed`, commands as `build` with nested `applyEdit` writes; the shim; `ProjectRules` for `paths` (AC-02, AC-04, AC-05)
- [x] T008 [P] `HostApiCodeTest`, `ProjectRulesPathsTest` (AC-01, AC-02, AC-04, AC-05)
- [x] T009 `Session`, `SubagentRunner`, `AgentDefinition.API` (AC-01)
- [x] T010 Events in `EventTypes`, `EventLevel`, `LogFormat`; `EventPrinter` and `app.js` lines; `CodeLinesTest` (AC-08)

## Group 4 — Docs
- [x] T011 `api.d.ts` and the regenerated `docs/api.md`; the agent's guide if it lists methods (AC-09)
- [x] T012 User guide section and settings row; threat model rows (AC-09)
- [x] T013 D-229, Q240, roadmap (AC-09)

## Group 5 — Checks
- [x] T014 `mvn test` on the changed modules, `ArchitectureTest`, `ThreatModelTest`
- [x] T015 macOS: the lsp and sandbox tests, and `RealServersTest` rename with a real server installed (AC-09)
- [x] T016 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T005, T006, T008, T009 |
| AC-02 | T004, T006, T007, T008 |
| AC-03 | T003, T004, T005, T006 |
| AC-04 | T007, T008 |
| AC-05 | T002, T003, T006, T007, T008 |
| AC-06 | T005, T006 |
| AC-07 | T001 |
| AC-08 | T010 |
| AC-09 | T011–T013, T015 |
