# Tasks 102 — Static analysis in CI

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-07

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — The locale bug

- [x] T001 `PermissionModeTest` and `ToolDefinitionTest.aDefinitionLoadsInATurkishLocale` with a Turkish default locale, failing first; `Locale.ROOT` (AC-03)

## Group 2 — Compiler

- [x] T002 `-Xlint:all,-serial,-processing`, warnings as errors and Error Prone in the root pom, `.mvn/jvm.config`, the checks turned off with reasons (AC-01, AC-02)
- [x] T003 Fix the lint and Error Prone findings in main and test code: `Locale.ROOT` for identifiers, charsets, reference equality, the volatile counters, time zones, unused code (AC-01, AC-02, AC-03)

## Group 3 — Architecture rules

- [x] T004 Modules from the root pom; rules for isolate setup, isolate widening, shell names and event construction; `rulesCatchViolations` (AC-04)

## Group 4 — CI

- [x] T005 [P] `lint` job: shellcheck, actionlint, ruff; fix their findings (AC-05)
- [x] T006 [P] `codeql.yml` (AC-06)
- [x] T007 [P] `dependabot.yml` (AC-07)

## Group 5 — Docs and checks

- [x] T008 D-135, Q146, roadmap, `CONTRIBUTING.md` (AC-08)
- [ ] T009 `mvn install` on Linux and macOS; CI green (AC-01, AC-02, AC-05, AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T009 |
| AC-02 | T002, T003, T009 |
| AC-03 | T001, T003 |
| AC-04 | T004 |
| AC-05 | T005, T009 |
| AC-06 | T006, T009 |
| AC-07 | T007 |
| AC-08 | T008 |
