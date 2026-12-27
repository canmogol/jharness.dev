# Tasks 240 — JHarness goes on in TypeScript on Bun, in this repository

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-27

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Before the move
- [x] T001 The user's yes to this spec, D-310 and Q-1 to Q-3
- [x] T002 The nine fixes from preview 3's release test merged in `bun-jharness`, green on all systems (AC-05)
- [x] T003 [P] What the port lacks of specs 235 and 236, written down for new specs: three roadmap rows
- [x] T004 [P] The port's history searched for secrets and large files: only made-up keys in tests; the largest file is 0.8 MB

## Group 2 — The code
- [x] T005 Branch `java`; its workflows start by hand only (AC-03)
- [x] T006 Java out (AC-04)
- [x] T007 The port merged in with its history; the script that compares each path (AC-01, AC-02)
- [x] T008 The 36 files (AC-01, AC-10)

## Group 3 — Checks and releases
- [x] T009 `ci.yml` and `ci-macos.yml`: tests on all systems, our lint steps (AC-05, AC-06)
- [x] T010 [P] The scripts that stay, with their own tests (AC-06)
- [x] T011 [P] Release workflow, installer, Homebrew formula; a trial without publishing (AC-07, AC-09)
- [x] T012 [P] Live eval and nightly; a trial against a stand-in before the merge, with a cheap selection of tasks right after it (AC-08): run 52134216603, Sonnet 5.6, 4 of 4 tasks (one with a build, one with MCP, one with subagents), $0.24

## Group 4 — Documents
- [x] T013 Constitution 2.1, CLAUDE.md, README, SECURITY.md, CONTRIBUTING.md, guide (AC-10)
- [x] T014 [P] `docs/testing/`: what became of each check (AC-12)
- [x] T015 [P] `specs/README.md`, roadmap, `product/differences.md` closed

## Group 5 — Proof
- [x] T016 All systems green; a home of 0.0.6 opened (AC-05, AC-11)
- [x] T017 Independent review, findings fixed
- [x] T018 After the merge: #396 and #397 closed, `bun-jharness` pointed here and archived
