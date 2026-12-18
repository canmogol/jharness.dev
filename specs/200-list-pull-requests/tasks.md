# Tasks 200 — Listing and viewing pull requests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-18

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Contracts and readers
- [ ] T001 [P] Contracts for the new calls in `contracts/forges/` (`github`, `bitbucket`, `bitbucket-datacenter`; new `gitlab` and `gitea`), from the public API descriptions; `ForgeContractTest` runs GET operations (AC-08)
- [ ] T002 `PullReader`, `PullView`, `Forge.reader()` and the five readers (AC-01, AC-02, AC-05)
- [ ] T003 `ForgeClient.list` and `view`: read base checks, capped answers, follow-up refusals as notes, client shutdown; `HttpOperations.forges()` (AC-03, AC-04, AC-06)

## Group 2 — git and the api
- [ ] T004 `GitOperations`: `prList` and `prView` fields, `pullTarget`, tokens by repository, summaries, offline (AC-01, AC-02, AC-07)
- [ ] T005 `HostApi.git`: both ops through `call`, `git.pr_listed` and `git.pr_viewed`, `git.credentials_needed`; `EventTypes` and the event schema (AC-04, AC-07)

## Group 3 — Tests
- [ ] T006 [P] `PullReadsTest`: every adapter on a fake server whose answers fit the contracts (AC-01–AC-06, AC-09)
- [ ] T007 [P] `GitPullReadsTest` (fields, kinds, offline) and a session test through `api.git` (AC-04, AC-07, AC-09)

## Group 4 — Docs and checks
- [ ] T008 `api.d.ts`, `docs/api.md`, `guide.md`, user guide, `docs/contract-tests.md` (AC-10)
- [ ] T009 `mvn verify` on the changed modules and a clean SpotBugs check
- [ ] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T004, T006 |
| AC-02 | T002, T004, T006 |
| AC-03 | T003, T006 |
| AC-04 | T003, T005, T006, T007 |
| AC-05 | T002, T006 |
| AC-06 | T003, T006 |
| AC-07 | T004, T005, T007 |
| AC-08 | T001 |
| AC-09 | T006, T007 |
| AC-10 | T008, T010 |
