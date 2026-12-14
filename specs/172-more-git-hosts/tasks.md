# Tasks 172 — Pull requests on more git hosts

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Adapters
- [x] T001 `GitRemote`, `ForgeRepo`, `Proposal`, the `Forge` interface and `ForgeClient` (address check, redaction, result shape) (AC-05, AC-06, AC-07)
- [x] T002 `GitHubForge` with `GitHubPulls` delegating, unchanged on github.com; Enterprise Server on `/api/v3` (AC-01)
- [x] T003 [P] `GitLabForge`: encoded project path, `PRIVATE-TOKEN`, `iid`/`web_url`, `Draft:` titles, messages (AC-02, AC-04)
- [x] T004 [P] `GiteaForge` for Gitea and Forgejo: request, token header, mapping, drafts refused, messages (AC-03, AC-04)
- [x] T005 `Forges`: built-in hosts, `git.hosts`, the unknown-host message (AC-04, AC-08)

## Group 2 — Settings and wiring
- [x] T006 `git.hosts` in `GitSettings`, user settings only (AC-08)
- [x] T007 `GitOperations.pullRequest` on every host: ssh and scp-like remotes, drafts, token by the git host, the product's "no token" message, the prompt line (AC-01–AC-04, AC-06, AC-07)
- [x] T008 `HostApi`, `Session` and `EventTypes`: open through `forges()`, `git.credentials_needed` and `git.pr_created`, `/extensions git` rows, a bad `git.hosts` stops start-up (AC-04, AC-05, AC-08)

## Group 3 — Tests
- [x] T009 [P] `GitRemoteTest`, `ForgesTest` (AC-06, AC-07, AC-08)
- [x] T010 [P] `GitLabForgeTest`, `GiteaForgeTest`, `ForgeClientTest` on a fake server (AC-01–AC-05, AC-07)
- [x] T011 [P] `GitHostsSettingsTest`, `GitPullRequestHostsTest`, `GitHostsSessionTest`; `GitOperationsTest`'s unknown remote moved off gitlab.com (AC-01, AC-04, AC-06–AC-08)

## Group 4 — Docs and checks
- [x] T012 User guide, README, `guide.md`, `api.d.ts` and `docs/api.md`, threat model, D-208, Q219, roadmap (AC-09)
- [x] T013 `mvn test` on the changed modules; mutation score of the new `jharness-net` code
- [x] T014 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T007, T010, T011 |
| AC-02 | T003, T007, T010, T011 |
| AC-03 | T004, T007, T010, T011 |
| AC-04 | T003, T004, T005, T007, T008, T010, T011 |
| AC-05 | T001, T008, T010 |
| AC-06 | T001, T007, T009, T011 |
| AC-07 | T001, T007, T009, T010, T011 |
| AC-08 | T005, T006, T008, T009, T011 |
| AC-09 | T012, T014 |
