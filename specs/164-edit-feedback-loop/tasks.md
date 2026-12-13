# Tasks 164 — Checks after edits and before done

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-13

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Setting
- [ ] T001 `CheckSettings`: parse and refuse; `Settings` field and key (AC-01)
- [ ] T002 Trust: untrusted project's `checks` ignored and listed, trusted applies (AC-02)

## Group 2 — Runs
- [ ] T003 `Checks`: changed paths per agent, glob match, the check's call in the agent's isolate, events, last results, on and off (AC-03, AC-06)
- [ ] T004 Trimming: failing lines first, then the tail, the cap (AC-04)
- [ ] T005 `AgentLoop`: `afterEdit` after a step, `beforeDone` before stop hooks with the continue limit and `checks.still_failing` (AC-03, AC-05)
- [ ] T006 Session and subagent wiring, `subagents` (AC-07)
- [ ] T007 `postTool` `{message}` into the step's result, capped (AC-08)

## Group 3 — Shown
- [ ] T008 [P] TUI lines and `/checks [on|off]`, not waiting for the turn; help (AC-09, AC-10)
- [ ] T009 [P] Browser step lines (AC-10)

## Group 4 — Tests
- [ ] T010 `CheckSettingsTest`, settings trust test (AC-01, AC-02)
- [ ] T011 `ChecksTest`: triggering rules, trimming, the loop limit, errors, gate denial, subagents, events (AC-03 to AC-07)
- [ ] T012 `HookRunnerTest`: postTool message and cap; preTool unchanged (AC-08)
- [ ] T013 TUI tests for the lines and `/checks` (AC-09, AC-10)

## Group 5 — Docs and checks
- [ ] T014 User guide (settings table, section with Maven, Node, Go and Python examples), `extensions.md`, `examples/checks/`, D-200, Q211, roadmap (AC-11)
- [ ] T015 tmux check `checks`, `docs/manual-checks.md`; run it on the native binary (AC-10)
- [ ] T016 `mvn test` on the changed modules
- [ ] T017 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T010 |
| AC-02 | T002, T010 |
| AC-03 | T003, T005, T011 |
| AC-04 | T004, T011 |
| AC-05 | T005, T011 |
| AC-06 | T003, T011 |
| AC-07 | T006, T011 |
| AC-08 | T007, T012 |
| AC-09 | T008, T013 |
| AC-10 | T008, T009, T013, T015 |
| AC-11 | T014 |
