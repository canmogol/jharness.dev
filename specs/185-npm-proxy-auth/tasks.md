# Tasks 185 — Ubuntu's npm through the proxy, and every refusal logged

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-15

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Cause and regression test
- [x] T001 Reproduce with npm 9.2.0 from the registry and from Ubuntu noble's debs against a logging proxy; name the cause (AC-01, AC-02)
- [x] T002 `ProxyNetworkTest#aRequestWithoutProxyCredentialsIsAnsweredOnLinuxAndLoggedEverywhere`, failing on master (AC-01, AC-03)

## Group 2 — Fix
- [x] T003 `ProxyBridge --auth` and `firstHead`; `ProxyBridgeTest` (AC-01, AC-03)
- [x] T004 `ProxyRoute.authFile()`, written by `ChildSandbox.wrap` for the caller; `ChildSandboxTest` (AC-03)
- [x] T005 [P] `network.refused` and `network.failed` in `EgressProxy`, the event contract and `LogFormat`; `EgressProxyTest` (AC-04)

## Group 3 — Ubuntu's npm
- [x] T006 `scripts/npm9-proxy-check.sh`; passes on Linux, fails with `E407` without `--auth` (AC-02)
- [x] T007 `Ubuntu npm 9 cases` step in `build.yml` (AC-02)

## Group 3b — Review fixes
- [x] T012 An https registry (TLS stub, test CA in `cafile`) reached by `CONNECT`, with `install` and `add`; fails with `E407` without `--auth` (AC-02)
- [x] T013 `network.refused` at most 20 a minute per status, then a count; test of a burst (AC-04)
- [x] T014 The proxy refuses whitespace before a colon, folded lines and two credential headers; the bridge leaves such heads and near-limit heads alone; tests of each (AC-03, AC-04)
- [x] T015 A client's own failures aren't `network.failed`; a short body gets a 400; test (AC-04)
- [x] T016 The refusal limit keys on status and reason, so challenges don't crowd out a wrong password; a line with no colon or name gets a 400 and an event; tests failing first (AC-04)
- [x] T017 Nothing is written after the session closes: the closed proxy ends its open connections (and forgets each one that ends) and logs no failure or refusal the close caused, a saved "always" is still logged, and a closed session log writes nothing and doesn't make its file again (the race behind `TuiModelErrorsTest`'s temp-folder clean-up); tests failing first (AC-04)

## Group 4 — Docs and checks
- [x] T008 User guide, threat model T-54, `docs/manual-checks.md`, D-221, Q232, roadmap (AC-05)
- [x] T009 `mvn verify` on the touched modules with `-am` and `ArchitectureTest`; lint tools (AC-01, AC-03, AC-04)
- [x] T010 The touched modules' tests on macOS arm64 (AC-03, AC-04)
- [x] T011 CI green (AC-02)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003, T009 |
| AC-02 | T001, T006, T007, T011, T012 |
| AC-03 | T002, T003, T004, T009, T010, T014 |
| AC-04 | T005, T009, T010, T013, T014, T015, T016, T017 |
| AC-05 | T008 |
