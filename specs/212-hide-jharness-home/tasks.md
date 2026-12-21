# Tasks 212 — Keep the agent out of the JHarness home

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.
The user chose option 1 (D-248).

## Group 1 — Regression tests first
- [x] T001 `FilePolicyTest`: workspace = home, holding the home, a linked `~/.jharness`, a mounted home, the user's own folder; fail on master (AC-01–AC-05)
- [x] T002 [P] `ChildSandboxTest`: children with the workspace at the home and above it, git included; the user's folder with another home; fail on master (AC-07, AC-08)

## Group 2 — The guard
- [x] T003 `FilePolicy`: JHarness folders, matching through links and case, `read`, `write`, `stage`, `delete`, `hidden`; `Session` passes its home (AC-01–AC-05)
- [x] T004 [P] `MountStore.check` and `MountsTest` (AC-04)
- [x] T005 [P] `ChildSandbox`: the user's `~/.jharness` hidden with `--home`; the empty folder read-only on Linux (AC-07, AC-08)
- [x] T006 `JharnessHomeApiTest`: the api with a temporary home as the workspace, its child and grandchild (AC-06)

## Group 3 — Docs and checks
- [x] T007 `docs/testing/threat-model.md` (T-10, T-11, T-20, F-22), the user guide, decision D-248 and Q259, the roadmap row (AC-09)
- [x] T008 `mvn verify` on `jharness-security`, `jharness-process`, `jharness-sandbox`, `jharness-agent`; `ThreatModelTest` (AC-01–AC-09)
- [x] T009 CI green

## Group 4 — Review fixes (PR #343)
- [x] T010 R1: `ChildSandboxTest` link-replacement tests first; Linux refuses processes, Seatbelt keeps the link (AC-10)
- [x] T011 [P] R2: instruction-file tests first; the home passed, the 3-argument `FilePolicy` constructor removed (AC-11)
- [x] T012 [P] R3: `SearchTest` cases first; rg messages told from paths (AC-12)
- [x] T013 R4: `PathSwapApiTest` first; reads, writes and deletes through `PlainFiles` (AC-13)
- [x] T014 R5: link further along test first; links followed as `realpath` does (AC-14)
- [x] T015 [P] R6: missing-folder test first; Linux refuses processes (AC-15)
- [x] T016 [P] R7: newline-name test first; rg `--null` (AC-16)
- [x] T017 R8: another-case test first (macOS); folders resolved and compared ignoring case (AC-14)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T001, T003 |
| AC-03 | T001, T003 |
| AC-04 | T001, T003, T004 |
| AC-05 | T001, T003 |
| AC-06 | T006 |
| AC-07 | T002, T005 |
| AC-08 | T002, T005 |
| AC-09 | T007, T008 |
| AC-10 | T010 |
| AC-11 | T011 |
| AC-12 | T012 |
| AC-13 | T013 |
| AC-14 | T014, T017 |
| AC-15 | T015 |
| AC-16 | T016 |
