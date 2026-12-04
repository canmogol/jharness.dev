# Tasks 086 — A smaller system prompt

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `ApiDocs.prompt`; `@help` on the rarely used types; `SystemPrompt` uses it; `ApiDocsTest.thePromptFormLeavesOutHelpOnlyTypes`, `SystemPromptTest` (AC-01)
- [x] T002 `ApiDocs.help`, `HostApi.help`, `Planning.guide`, shim, always in an agent's tools; `ApiDocsTest.helpShowsAMethodWithItsTypes`, `agentCodeCallsIt`; `CustomAgentTest`, `AgentsTest` (AC-02)
- [x] T003 The guide behind `api.help("jharness")`; `GuideTest.theAgentGetsIt` (AC-03)
- [x] T004 `docs/api.md`, contract counts, native metadata (AC-04)
- [x] T005 Live eval and probes, master against this branch (AC-05)
- [x] T006 Full build on Linux and macOS; extensions guide, D-119, Q130, D-096 note, roadmap (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T004 |
| AC-05 | T005 |
| AC-06 | T006 |
