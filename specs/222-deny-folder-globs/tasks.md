# Tasks 222 — A denied folder denies what it holds

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-22

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests first
- [x] T001 `DenyListFolderTest` and `FilePolicyTest`: paths in a denied folder, neighbours, `a/*`, mounts, links; seen failing (AC-01, AC-02)
- [x] T002 [P] Agreement test over the globs of AC-01, AC-02 and AC-07: calls by name, Java search, rg, the sandbox's walk, git output (AC-03, AC-07)
- [x] T003 [P] `ChildSandboxTest`: a `reads` glob gives back no more than before, the four spellings included (AC-04, AC-07)

## Group 2 — The fix
- [x] T004 `DenyList.denied` tests the folders above; `only` keeps the exact match (AC-01, AC-02, AC-04, AC-05)
- [x] T005 The four spellings, in `DenyList` and in what rg gets (AC-03, AC-07)

## Group 3 — Docs and checks
- [x] T006 D-255, Q266, threat model T-10, user guide, roadmap row (AC-08)
- [x] T007 `mvn verify` on the four modules and the docs tests (AC-01–AC-05, AC-07, AC-08)
- [x] T008 macOS run (AC-03, AC-06)
- [ ] T009 CI green

## Group 4 — Review of 754fa063
- [x] T010 One meaning per glob, tested over every mark, body and ending (F1; AC-01, AC-03, AC-07)
- [x] T011 A workspace `reads` glob gives back no hidden home file (F2; AC-09)
- [x] T012 Deny-listed links in a denied folder still hide their targets (F3; AC-10)
- [x] T013 rg's `[!x]` in the list of engine differences (F4; AC-03)
- [x] T014 A folder read back is read-only in every spelling (F5; AC-09)
- [x] T015 Child visibility compared with c600665d over random cases (18,000 set-ups, 174,618 file checks per sandbox: none hidden before is visible, none read-only before is writable), a small fixed set kept as `WorkspaceHidesTest` (AC-04, AC-10)
- [x] T016 Hidden and read-back paths inside each other checked with real children; a hidden home file `~/PATH` gives back is read-only with the home as the workspace (AC-09, AC-10)
- [x] T017 On Linux only a read-back path that meets a hidden one is bound before the hidden paths; the rest stay after them, as before (AC-04, AC-09)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T001, T004 |
| AC-03 | T002, T005, T008 |
| AC-04 | T003, T004 |
| AC-05 | T004, T007 |
| AC-06 | T008 |
| AC-07 | T002, T003, T005, T007 |
| AC-08 | T006, T007 |
| AC-09 | T011, T014, T015, T016, T017 |
| AC-10 | T012, T015, T016 |
