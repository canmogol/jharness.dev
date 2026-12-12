# Tasks 155 — Nightly green again

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-12

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Future defaults
- [x] T001 `future-defaults` uses `./.github/actions/host-setup`; `NATIVE_IMAGE_OPTIONS` on the native builds only (AC-01)
- [x] T002 The native steps report: `continue-on-error`, runs after their builds, failed smoke checks in the summary, warnings (AC-02)

## Group 2 — Mutation
- [x] T003 PIT for `jharness-security` as the nightly runs it; list the surviving mutants in code changed since 2026-12-08 (AC-03)
- [x] T004 [P] `AnswerSourceAndEventsTest` and the skills hint in `FilePolicyTest` (AC-03)
- [x] T005 [P] `GitHubPullsTest` loads `HttpClients` first, so `HttpOperationsTest` passes under PIT (AC-03)
- [x] T006 [P] `CallerCredentialsTest` and `HttpClientsCallerTest` for the proxy's per-caller credentials (AC-03)
- [x] T007 PIT for `jharness-security`, `jharness-net` and `jharness-process`: each at or above its threshold (AC-03)
- [x] T008 [P] The spotbugs job's last runs are green (AC-04)

## Group 3 — Docs and checks
- [x] T009 `CONTRIBUTING.md`, D-191, Q202, roadmap (AC-05)
- [x] T010 CI green
- [x] T011 Nightly green (a nightly run after the merge) (AC-01, AC-02, AC-03, AC-05)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T011 |
| AC-02 | T002, T011 |
| AC-03 | T003, T004, T005, T006, T007, T011 |
| AC-04 | T008 |
| AC-05 | T009, T010, T011 |
