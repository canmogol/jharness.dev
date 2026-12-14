# Tasks 169 — Load tests

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-14

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Driver
- [x] T001 `scripts/load.py run`: the TUI in a pseudo-terminal (soak.py's), a model server that routes recorded replies by marker, home, workspace, generated tree and files, MCP servers, plugins, network rule; sampling; Ctrl-D and the leftover checks (AC-01)
- [x] T002 Bursts: 16 background subagents and 2 refused, each with files, `rg`, git, `api.http` and MCP; echo timing at the main prompt (AC-02)
- [x] T003 Large outputs: `rg` over the tree, `git diff` of 19 MB, 9.5 MB written and 19 MB refused, reads in parts, 10 MB printed, a 2 MB reply (AC-03)
- [x] T004 Viewers: `/view`, 7 reading and 1 stuck, a ninth refused, bursts with them, every event checked, the stuck one's slot (AC-04)
- [x] T005 An MCP server with 500 tools (`fake_mcp_server.py --tools`), 5 plugins on every event (AC-05)

## Group 2 — Fixes (each with its test first)
- [x] T006 `Diffs`: a large changed middle is one hunk; a diff line is cut at 2,000 characters (`DiffsTest`) (AC-06)
- [x] T007 Viewer: the queue holds the backlog; no line lost after a full batch; a stuck viewer cut and its slot freed (`SessionViewerTest`); the page skips events it has shown (`ViewerReconnectTest`); `LiveFeed` keeps nothing per event (`ViewTest`) (AC-06)
- [x] T008 HTTP clients: a request's client and a closed subagent's model client are shut down (`HttpOperationsTest`, `SubagentModelTest`) (AC-06)

## Group 3 — Verdict and CI
- [x] T009 Bounds and checks, `summary.md`, `load.py analyze`; `scripts/load-test.py` in the `lint` job; `ruff` (AC-07)
- [x] T010 `nightly.yml` job `load` on linux-amd64 and macos-aarch64, `load-rounds`, summary and artifact; `actionlint`, action pins (AC-08)

## Group 4 — Runs and docs
- [x] T011 Nightly-length and longer runs on Linux; bounds from them; findings in `spec.md` (AC-09); a run on macOS arm64 by hand is still to do
- [x] T012 `docs/load-test.md`, `CONTRIBUTING.md`, D-205, Q216, roadmap (AC-10)
- [ ] T013 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T011 |
| AC-02 | T002, T011 |
| AC-03 | T003, T011 |
| AC-04 | T004, T011 |
| AC-05 | T005, T011 |
| AC-06 | T006, T007, T008 |
| AC-07 | T009, T013 |
| AC-08 | T010, T013 |
| AC-09 | T011 |
| AC-10 | T012 |
