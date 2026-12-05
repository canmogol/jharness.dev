# Tasks 089 — Folders for /mount, and Tab that doesn't guess

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `MountChoices`: the workspace's neighbours, `~/` and `/`; `MountChoicesTest.nothingTypedOffersTheWorkspacesNeighbours` (AC-01)
- [x] T002 Folders in the typed folder, hidden ones after a dot, never the workspace or `~/.jharness`; `MountChoicesTest` (AC-02)
- [x] T003 Tab after `/mount` in `Tui.completeCommand`; `\ ` read as a space; `TuiTest.mountCompletesFolders` (AC-01, AC-03)
- [x] T004 Typo matching off; `TuiTest.mountCompletesFolders` checks `/.` (AC-04)
- [x] T005 Full build on Linux and macOS; user guide, D-122, Q133, roadmap (AC-05)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T005 |
