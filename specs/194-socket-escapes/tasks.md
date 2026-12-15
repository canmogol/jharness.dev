# Tasks 194 — Socket escapes

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Linux: regression tests first
- [x] T001 [P] `ChildSandboxTest`: a listening socket in a test-made runtime folder and the real session and system buses aren't connectable from a real child; `/run` is empty but for the listed links (AC-01, AC-06)
- [x] T002 [P] `ChildSandboxTest`: host-bound stream and datagram sockets outside, in the home and in the workspace aren't connectable; the proxy socket is; the cap (AC-02, AC-06)
- [x] T003 [P] `ChildSandboxTest`: a host abstract socket is out of reach; a scan from inside finds nothing connectable but the proxy socket (AC-03)
- [x] T004 [P] `ESC-09` in the security suite (AC-06)
- [x] T005 Run them and see each fail on the old code (AC-06)

## Group 2 — Linux: fix
- [x] T006 `ChildSandbox`: emptied runtime folders, what is put back, `/dev/null` over host-bound sockets, the cap (AC-01, AC-02)
- [ ] T007 The tests pass; the process module's tests (git, Maven, npm, the proxy route) pass; native smoke `--security` on Linux (AC-04, AC-06)

## Group 3 — macOS (after spec 184 merges)
- [x] T008 Trace the Mach lookups of git over https, Maven, Gradle, npm, pnpm, Yarn, Go, uv, pip, Cargo, curl, the JDK, Node and an MCP server on the Mac (AC-05)
- [x] T009 Regression test with real Seatbelt: a user service outside the list is refused; `ESC-09`'s macOS part (AC-05, AC-06)
- [x] T010 The profile's Mach lookups narrowed to the list; the tools and the suites pass on the Mac (AC-05, AC-06)

## Group 4 — Docs
- [x] T011 `docs/threat-model.md` and `ThreatModelTest`; `docs/security-suites.md` (AC-07)
- [x] T012 `docs/user-guide.md` (AC-07)
- [x] T013 D-226, Q237, roadmap (AC-07)

## Group 5 — Checks
- [ ] T014 `mvn test` on the changed modules and lint
- [ ] T015 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T006 |
| AC-02 | T002, T006 |
| AC-03 | T003 |
| AC-04 | T007 |
| AC-05 | T008, T009, T010 |
| AC-06 | T001–T005, T007, T009, T010 |
| AC-07 | T011, T012, T013, T015 |
