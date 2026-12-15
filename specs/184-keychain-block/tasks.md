# Tasks 184 — Keychain block

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 [P] `ChildSandboxTest#seatbeltProfileDeniesTheKeychain`: the Mach denies after `(allow mach-lookup)`, the folder deny after every allow with every grant, no trustd or `/Library/Keychains` (AC-01, AC-02)
- [x] T002 [P] `ESC-08` loses its `KNOWN` entry (AC-01)
- [x] T003 Run both on the Mac on master's profile and see them fail (AC-01)

## Group 2 — The block
- [x] T004 `ChildSandbox.seatbeltProfile`: the Mach denies and the keychain folder deny; `keychains()` (AC-02)
- [x] T005 `ChildSandbox.keychainRefused`, `BuildOperations.keychainHint`, `McpServers.keychainNote`; `BuildOperationsTest#aKeychainRefusalGetsAHintOnMacOs`, `McpServersTest` (AC-04)
- [x] T006 On the Mac: `ChildSandboxTest`, `SecuritySuiteTest` (`ESC-08` passes), `McpSessionTest` (AC-02)

## Group 3 — Checks on the Mac
- [x] T007 Git fetch over https, `npm ci`, `mvn -q -o validate` and a Maven compile, a node MCP server, `curl` over https from a child, `gh`- and keytar-style token reads and their hints; results in plan.md (AC-03, AC-04)
- [x] T008 Native smoke `--security` (AC-03)

## Group 4 — Docs and finish
- [x] T009 `docs/user-guide.md`, `docs/threat-model.md` (T-65, F-07), `docs/security-suites.md`, spec 179's plan section (AC-05)
- [x] T010 D-220, Q231, the roadmap (AC-05)
- [x] T011 `mvn verify` on the changed modules with `-am`, `ArchitectureTest`, `SecuritySuiteTest`, `ThreatModelTest` (AC-02, AC-04, AC-05)
- [x] T012 CI green

## Group 5 — Review findings
- [x] T013 R-01: `ESC-08` queries the data-protection keychain; seen failing on the first block on the Mac; every keychain Mach service denied; `ChildSandboxTest` lists them (AC-02)
- [x] T014 R-02: the matcher takes only real refusals, the write hint first; `BuildOperationsTest`, `McpServersTest` (AC-04)
- [x] T015 The Mac checks and the native smoke again; the user guide, T-65, D-220 and the suites doc name what's blocked (AC-03, AC-05)
- [x] T016 CI green again
- [x] T017 R-03 to R-06: conditional hint with a loose match after the write hint, the MCP note on every handshake failure on macOS; tests with the real library outputs; the docs on trustd, the system keychain, Java and the brokers left open (AC-04, AC-05)
- [x] T018 CI green after the second review

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003 |
| AC-02 | T001, T004, T006, T011, T013 |
| AC-03 | T007, T008, T015 |
| AC-04 | T005, T007, T011, T014, T017 |
| AC-05 | T009, T010, T011, T015, T017 |
