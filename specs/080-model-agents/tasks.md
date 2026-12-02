# Tasks 080 — Agents the model writes, and continuing subagents

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `AgentStore` list, check (staged read, model, narrowing tools), apply; `Planning`, `PlanState`, `HostApi`; `AgentsTest.theModelWritesAgents`, `refusedChanges`, `agentsOnlyNarrow` (AC-01 to AC-03)
- [x] T002 `SubagentRunner.message`, `Run.byUser`, `tools`, `turns`; `HostApi.messageAgent`; richer `api.agents()`; `AgentsTest.aFollowUpKeepsTheConversation`, `aBackgroundFollowUp`, `refusedFollowUps` (AC-04, AC-05)
- [x] T003 Shim, `api.d.ts`, metadata, `AgentDefinition.API`; `ApiContractTest`, `ApiReferenceTest` (AC-01 to AC-05)
- [x] T004 System prompt rule; events; TUI lines; status line; the refused write names the call; `TuiTest.continuedSubagentsSaySo`, `StatusLineTest.aContinuedSubagentRunsAgain`, `FilePolicyTest.configurationWritesNameTheCall` (AC-06)
- [x] T005 Full build on Linux and macOS; native smoke run (AC-07)
- [x] T006 Extensions, user guide, api reference, D-113, Q123, roadmap (AC-08)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003 |
| AC-02 | T001, T003 |
| AC-03 | T001, T003 |
| AC-04 | T002, T003 |
| AC-05 | T002, T003 |
| AC-06 | T004 |
| AC-07 | T005 |
| AC-08 | T006 |
