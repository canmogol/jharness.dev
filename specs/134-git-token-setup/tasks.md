# Tasks 134 — Git token setup: clear errors and per-owner and per-repository tokens

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Security tests first
- [x] T001 `GitServer`: owner/repository paths, a token per repository, a request log, redirects (AC-09)
- [x] T002 `GitTokenScopeTest`: repository token only to its repository, most specific key, userinfo refused, encoded path, changed remote, other remotes and submodules, redirect; 5 of 7 fail on the old code (AC-03, AC-09)

## Group 2 — Keys and matching
- [x] T003 `GitCredentials`: `Key.parse`, `Target.of`, `best` (AC-01, AC-02)
- [x] T004 `GitSettings` validates keys with it; duplicates by case are errors (AC-01)
- [x] T005 [P] `GitCredentialsTest`, `SettingsTest`, `LayeredSettingsTest` (AC-01, AC-02)

## Group 3 — Sending and messages
- [x] T006 `GitOperations`: one token per run, scoped to the remote's URL; userinfo refused and never echoed (AC-03)
- [x] T007 `GitOperations.credentialHint`, `setup`, secret names; `toJson` with `hint` (AC-05)
- [x] T008 `pr`: remote first, token per repository, the no-token message; `GitHubPulls` 401 and 403 with the token's source; `HttpException.status` (AC-04, AC-05)
- [x] T009 `HostApi`: `hint` in the result, `git.credentials_needed`; `EventTypes` (AC-05, AC-08)
- [x] T010 `Session`: start-up message, secret names to `GitOperations`, `/extensions git`; `TuiCommands`, `Completion` (AC-06, AC-08)
- [x] T011 `EventPrinter` notice, `LogFormat` line and failure (AC-08)
- [x] T012 [P] `GitTokenScopeTest` hints, `GitOperationsTest.pullRequestsUseTheirRepositorysToken`, `GitHubPullsTest` 401, 403 and redirect, `GitTokensTest`, `LogFormatTest`, `TuiTest` (AC-04, AC-05, AC-06, AC-08)

## Group 4 — Help and docs
- [x] T013 `guide.md` "Git tokens", `api.d.ts`, `docs/api.md` (AC-07)
- [x] T014 `REPO-12` in `SecuritySuite` and `docs/security-suites.md` (AC-09)
- [x] T015 User guide git section and settings row, D-169, Q180, roadmap (AC-10)

## Group 5 — Check
- [x] T016 `mvn -o verify -DskipNative`; the user's case with a placeholder token (AC-01 to AC-09)
- [x] T017 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T004, T005, T016 |
| AC-02 | T003, T005, T016 |
| AC-03 | T002, T006, T016 |
| AC-04 | T008, T012, T016 |
| AC-05 | T007, T008, T009, T012, T016 |
| AC-06 | T010, T012, T016 |
| AC-07 | T013, T016 |
| AC-08 | T009, T010, T011, T012, T016 |
| AC-09 | T001, T002, T014, T016 |
| AC-10 | T015 |
