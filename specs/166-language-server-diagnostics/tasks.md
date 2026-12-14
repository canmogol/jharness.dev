# Tasks 166 — Language server diagnostics after edits

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Settings
- [x] T001 `LanguageServerSettings`: shipped entries, keys, ranges; `Settings` gets `languageServers` (AC-08)
- [x] T002 The project layer: a trusted project sets only `enabled` for known names; untrusted sets nothing (AC-08)
- [x] T003 `LanguageServerSettingsTest` (AC-08)

## Group 2 — Client and servers
- [x] T004 `jharness-lsp` module; `LspConnection` with framing, requests, the server's requests (AC-01)
- [x] T005 [P] `LspConnectionTest` (AC-01)
- [x] T006 `LspServer`: start, `initialize`, sync, diagnostics, stop and kill (AC-02, AC-03)
- [x] T007 `LanguageServers`: changes per agent, roots, lazy start on one thread, wait, report, later reports (AC-03, AC-05)
- [x] T008 Restart once then off; limits with `ProcessUsage`; idle; `/lsp` text; close (AC-02, AC-06, AC-07)
- [x] T009 `ProcessRunner.Live.handle()`; the FFM downcall in reachability metadata (AC-02)
- [x] T010 [P] `fake_lsp_server.py`, `LanguageServersTest`, `ProcessUsageTest`: diagnostics, cap, slow start, crash, failed start, limits, idle, off, trust, close, hidden files (AC-02, AC-03, AC-05, AC-06, AC-07)

## Group 3 — Session, terminal, browser
- [x] T011 `AgentLoop.StepFeedback`; `Session` and `SubagentRunner` wiring; `describeLanguageServers`, `languageServersOn` (AC-03, AC-04)
- [x] T012 Events in `EventTypes` and `LogFormat` (AC-04)
- [x] T013 `/lsp` in `Tui.HELP`, `CommandRouter`, `Completion`, `TuiCommands`; step lines in `EventPrinter` (AC-04)
- [x] T014 `app.js` step lines (AC-04)
- [x] T015 [P] `LanguageServerSessionTest`, `LspLinesTest` (AC-03, AC-04, AC-08)

## Group 4 — Docs
- [x] T016 Constitution Article IV and `CLAUDE.md` (AC-09)
- [x] T017 D-202, Q213, roadmap (AC-09)
- [x] T018 User guide section and settings row, `docs/extensions.md`, `guide.md` and the README (AC-09)

## Group 5 — Checks
- [x] T019 `mvn test` on the changed modules, `ArchitectureTest`, lint
- [x] T020 Native build of `jharness-cli` on Linux (AC-02)
- [x] T021 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T004, T005 |
| AC-02 | T006, T008, T009, T010, T020 |
| AC-03 | T006, T007, T010, T011, T015 |
| AC-04 | T011–T015 |
| AC-05 | T007, T010 |
| AC-06 | T008, T010 |
| AC-07 | T008, T010 |
| AC-08 | T001–T003, T015 |
| AC-09 | T016–T018 |
