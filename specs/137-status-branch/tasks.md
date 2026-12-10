# Tasks 137 — Branch in the status line

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-10

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 [P] `GitHeadTest`: a branch, a detached HEAD, a subfolder, a worktree's and a submodule's `.git` file, no repository, a long name, a hostile name, links, a big file and a FIFO (AC-02, AC-03)
- [x] T002 [P] `BranchWatchTest`: `session.started`'s branch, one `git.branch` per change, the agent's `git switch`, an outside switch, no event while nothing changes (AC-04, AC-05)
- [x] T003 [P] `StatusLineTest`: `NAME (BRANCH)`, detached, outside git, a long name, `git.branch`, the snapshot, a hostile name in the default line and a script's, the example script (AC-01, AC-03, AC-06)
- [x] T004 [P] `TuiBrowserControlTest` (the state's `branch` after an outside switch) and `ViewerBranchTest` (`jharnessWhere`, textContent) (AC-07)

## Group 2 — Host
- [x] T005 `GitHead`; `Session.gitHead`, `checkBranch`, `watchBranch`; `session.started` fields; `git.branch` in `EventTypes` and `LogFormat` (AC-02, AC-04, AC-05)
- [x] T006 `StatusState`, `StatusLine` and `Tui`; `BrowserControl.state`'s `branch` (AC-01, AC-03, AC-04, AC-07)

## Group 3 — Browser view
- [x] T007 `jharnessWhere`, `session.started`, `git.branch` and the control state in `app.js` (AC-07)

## Group 4 — Docs and checks
- [x] T008 `examples/statusline.js`, `docs/extensions.md`, the user guide (AC-06, AC-08)
- [x] T009 The branch check in `tui-tmux-check.py`; the header checks in `viewer-check.mjs` (AC-08)
- [x] T010 Manual checks, D-172, Q183, roadmap (AC-08)

## Group 5 — Check
- [ ] T011 `mvn -o verify`; both scripts on the native binary on Linux (AC-08)
- [ ] T012 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T003, T006 |
| AC-02 | T001, T005 |
| AC-03 | T001, T003, T006 |
| AC-04 | T002, T005, T006 |
| AC-05 | T002, T005 |
| AC-06 | T003, T008 |
| AC-07 | T004, T006, T007 |
| AC-08 | T008, T009, T010, T011, T012 |
