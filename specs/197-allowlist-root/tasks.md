# Tasks 197 — A child's root from an allowlist

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Regression tests first
- [x] T001 [P] `HostSocketsTest`: the F-09, F-10 and F-11 tests fail hard; a new F-08 test (relative and moved sockets outside the allowed folders) (AC-02)
- [x] T002 [P] `ChildSandboxTest`: a real child can't see a host folder outside the allowlist and can't write its root, and runs bash, Python and git (AC-01)
- [x] T003 [P] `ESC-09`: a socket the host binds after the child started (AC-02, AC-07)
- [x] T004 Run them and see each fail on the old code (AC-02)

## Group 2 — The allowlist
- [x] T005 `RootAllowlist`: system folders, links kept as links, toolchain folders from argv and environment, home defaults, never `/`, `/tmp` or the home; `RootAllowlistTest` (AC-01, AC-03)
- [x] T006 `ChildSandbox`: the root from the allowlist, read-only; `HostSockets.covered` only inside bound folders; `ProcessRunner` passes the environment (AC-01, AC-02, AC-05)
- [x] T007 `processes.readable` and `Policy.readable`; a user tool's `reads` takes any `~/PATH` (AC-04)
- [x] T008 `process.unlisted` and the build `hint` (AC-06)
- [x] T009 The process module's tests pass (git, Maven, Gradle, npm, the proxy route, hidden files, spec 194's rules) (AC-05, AC-07)

## Group 3 — Docs
- [x] T010 `docs/threat-model.md` (F-08 to F-11 fixed, T-67, the remaining gap) and `ThreatModelTest`; `docs/security-suites.md` (AC-08)
- [x] T011 `docs/user-guide.md`: the sandbox section and `processes.readable` (AC-08)
- [x] T012 D-227, roadmap (AC-08)

## Group 4 — Checks
- [x] T013 Child start time before and after on the VPS; a native `--version` (AC-07). `ProcessRunner` running `/usr/bin/true` 100 times after a warm-up, two runs each: master 22.0 and 22.7 ms median (p90 28 ms), `wrap` 9.4 and 8.8 ms; this branch 18.9 and 16.3 ms (p90 23 and 21 ms), `wrap` 3.3 and 3.5 ms: fewer socket covers outweigh the extra binds. `--version` starts no child; the native start-up and replayed-turn numbers come from CI's perf gate
- [ ] T014 `mvn test` on the changed modules on Linux; the sandbox and security suites on macOS (AC-07)
- [ ] T015 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T005, T006 |
| AC-02 | T001, T003, T004, T006 |
| AC-03 | T005 |
| AC-04 | T007 |
| AC-05 | T006, T009 |
| AC-06 | T008 |
| AC-07 | T003, T009, T013, T014, T015 |
| AC-08 | T010, T011, T012 |
