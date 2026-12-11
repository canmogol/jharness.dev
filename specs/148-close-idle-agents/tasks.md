# Tasks 148 — Closing idle subagents

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-11

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Tests
- [x] T001 `CloseAgentsTest`: stopAgent closes an idle subagent (isolate freed, listed with `open: false`, messageAgent refused, a second close a no-op, one event), stops a running one first, refuses the attended and user-started ones; `idleMs`; the user's close, `/close idle` and a running one refused (AC-01, AC-02, AC-03, AC-04, AC-05, AC-06)
- [x] T002 [P] `TuiTest`: `/close`, `/close NAME`, `/close idle`, the OPEN column, `/help`, Tab, no close line on main (AC-06, AC-07, AC-08)
- [x] T003 [P] `ViewerAgentCardsTest` and `TuiBrowserControlTest`: Close on a finished open card only; the closed meta; `agent.close` (AC-09)

## Group 2 — Host
- [x] T004 `SubagentRunner` and `Session`: close, `idleMs`, `subagent.closed`, the locks (AC-01, AC-02, AC-03, AC-04, AC-05)
- [x] T005 `api.d.ts`, `HostApi`, `Subagents`, `docs/api.md`; `EventTypes`, `LogFormat` (AC-05)
- [x] T006 The system prompt's subagent line (AC-10)

## Group 3 — UIs
- [x] T007 `/close` in `CommandRouter`, `TuiCommands`, `/help`, `Completion`; the OPEN column; `EventPrinter` quiet on main (AC-06, AC-07, AC-08)
- [x] T008 `agent.close` in `BrowserControl`; the card's Close and closed mark; the log line (AC-08, AC-09)

## Group 4 — Docs and checks
- [x] T009 `viewer-check.mjs` clicks Close; `tui-tmux-check.py` runs `/close idle` (AC-11)
- [x] T010 User guide, manual checks, D-183, Q194, roadmap (AC-11)

## Group 5 — Check
- [x] T011 `mvn -o verify -DskipNative`; `viewer-check.mjs` and `tui-tmux-check.py` on the native binary on Linux (AC-11)
- [ ] T012 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T004 |
| AC-02 | T001, T004 |
| AC-03 | T001, T004 |
| AC-04 | T001, T004 |
| AC-05 | T001, T004, T005 |
| AC-06 | T001, T002, T007 |
| AC-07 | T002, T007 |
| AC-08 | T002, T007, T008 |
| AC-09 | T003, T008 |
| AC-10 | T006 |
| AC-11 | T009, T010, T011, T012 |
