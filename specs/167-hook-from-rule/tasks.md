# Tasks 167 — Hooks from prose rules

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Host
- [x] T001 `HookFromRule.rules` and `prompt`; `Session.instructionRules` (AC-01, AC-02)
- [x] T002 `HookFromRule.parse` and `test`; `HookRunner.probeJs`, `callJs`, `preToolInput` (AC-02, AC-03)
- [x] T003 `Session.draftHook`, `hookQuestion`, `saveHook`, `writeHook`, `projectHookProblem`; the four events in `EventTypes` and `LogFormat` (AC-03, AC-04, AC-05, AC-06)
- [x] T004 Tests: `HookFromRuleTest` (rules, reply, pass, fail, throw, limit, refused api, cannot, no, yes then load at the next start, name taken, trust, link) (AC-01–AC-06)

## Group 2 — Terminal and browser
- [x] T005 `/hook-from-rule` in `CommandRouter`, `TuiCommands`, `Tui` (`draftHook` on the worker through `startJob`), `HELP`, Tab; command names with `-` (AC-01, AC-04)
- [x] T006 [P] Browser: `jharnessHookStep` step lines (AC-06)
- [x] T007 Tests: `TuiHookFromRuleTest` (list, yes, no, untrusted, trusted, cannot, help and Tab), `ViewerHookStepsTest` (AC-01–AC-06)

## Group 3 — Docs and checks
- [x] T008 `docs/extensions.md` "Hooks from rules", `docs/user-guide.md`, `README.md`, `guide.md`, D-203, Q214, roadmap (AC-07)
- [x] T009 `scripts/tui-tmux-check.py --only hook-from-rule`, run at 80x24, 120x40, 50x16 on a native build; `docs/manual-checks.md` row (AC-07)
- [x] T010 `mvn test` on the changed modules, `ruff check scripts/`
- [ ] T011 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004, T005, T007 |
| AC-02 | T001, T002, T004, T007 |
| AC-03 | T002, T003, T004 |
| AC-04 | T003, T004, T005, T007 |
| AC-05 | T003, T004, T007 |
| AC-06 | T003, T006, T007 |
| AC-07 | T008, T009 |
