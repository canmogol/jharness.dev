# Tasks 173 — Bitbucket pull requests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-16

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Contracts and adapters
- [x] T001 [P] `contracts/forges/bitbucket/` and `contracts/forges/bitbucket-datacenter/` from Atlassian's public docs; `ForgeContractTest` runs them, paths from `params` (AC-08)
- [x] T002 [P] `BitbucketCloudForge`: bitbucket.org remotes, `api.bitbucket.org/2.0`, Bearer, body, `id`/`links.html.href`, drafts, messages (AC-01, AC-02, AC-04, AC-05, AC-07)
- [x] T003 [P] `BitbucketDataCenterForge`: `/scm/`, 7999 and scp-like remotes, `rest/api/latest`, Bearer, `fromRef`/`toRef`, drafts from 8.18, messages (AC-01, AC-03, AC-04, AC-05)
- [x] T004 `Forges` and `GitSettings.KINDS`: the two kinds, `bitbucket` for bitbucket.org only, the unknown-host message; `Forge.gitAuthorization` and `draftDropped`, `ForgeClient`'s draft line (AC-01, AC-03, AC-07)

## Group 2 — git
- [x] T005 `GitOperations`: keys through the host's adapter (`/scm/` dropped), the host's git header, Bitbucket's needs in push hints, two-word products in `unmapped()` (AC-04, AC-06, AC-07)

## Group 3 — Tests
- [x] T006 [P] `BitbucketCloudForgeTest`, `BitbucketDataCenterForgeTest` on fake servers whose answers fit the contracts; `ForgesTest` (AC-01–AC-05, AC-07, AC-08)
- [x] T007 [P] `GitHostsSettingsTest`, `GitBitbucketTest`, `GitHostsSessionTest` (AC-01, AC-04, AC-06, AC-07)

## Group 4 — Docs and checks
- [x] T008 User guide, README, `guide.md`, `api.d.ts` and `docs/api.md`, contract-tests and threat model docs, D-228, Q239, roadmap (AC-09)
- [x] T009 `mvn test` on the changed modules on Linux and macOS
- [x] T010 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T003, T004, T006, T007 |
| AC-02 | T002, T006 |
| AC-03 | T003, T004, T006 |
| AC-04 | T002, T003, T005, T006, T007 |
| AC-05 | T002, T003, T006 |
| AC-06 | T005, T007 |
| AC-07 | T002, T004, T005, T006, T007 |
| AC-08 | T001, T006 |
| AC-09 | T008, T010 |
