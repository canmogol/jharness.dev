# Tasks 179 — Hardening follow-ups

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 [P] `HookTest`, `CommandTest`, `PluginLibraryTest`, `ToolDefinitionTest`, `StatusLineTest`: a file another user owns (the load runs as another `user.name`) and a folder others can write are refused with the shared wording; group write loads (AC-01)
- [x] T002 [P] `CustomAgentTest`, `SkillsTest`, `FunctionsTest`, `UserFilesTest`: group write loads; root's files load (AC-01, AC-02)
- [x] T003 [P] `SearchTest#ripgrepRunsWithoutTheWorkspaceWalk` (AC-03)
- [x] T004 Run them and see the owner and `rg` tests fail (AC-01, AC-03)

## Group 2 — Fixes
- [x] T005 `UserFiles` to `jharness-security`, root allowed; the five loaders call it (AC-01, AC-02)
- [x] T006 `RipgrepSearch.GRANTS` (AC-03)
- [x] T007 `ESC-08`, `World.host`, its recorded exception; the profile change written in plan.md (AC-04)
- [x] T008 `pluginsOn` in the control state, `jharnessPluginsShown`, the empty pane's line and Reload; `ViewerPluginsTest`, `TuiBrowserControlTest` (AC-05)

## Group 3 — Docs and checks
- [x] T009 `docs/threat-model.md` (T-26, T-45, T-64, F-07), `docs/security-suites.md`, `docs/extensions.md`, `docs/user-guide.md` (AC-03, AC-04, AC-06)
- [x] T010 D-215, D-186 and D-213 amended, Q226, roadmap, the CLAUDE.md merge line (AC-06)
- [x] T011 `scripts/viewer-check.mjs --only plugins-empty`; run it with `plugins` on Chromium, Firefox and WebKit with a native build; `docs/manual-checks.md` (AC-05)
- [x] T012 `mvn test` on the changed modules, the security suites and `ThreatModelTest`
- [x] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T004, T005 |
| AC-02 | T002, T005 |
| AC-03 | T003, T004, T006, T009 |
| AC-04 | T007, T009 |
| AC-05 | T008, T011 |
| AC-06 | T009, T010, T013 |
