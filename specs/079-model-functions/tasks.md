# Tasks 079 — Functions the model writes

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `FunctionLibrary`: folders, trust, file checks, limits, reload on change; `FunctionsTest.loading` (AC-01)
- [x] T002 `AgentIsolate.useFunctions` and the lazy `fn` registry; main and subagent isolates; `FunctionsTest.loading`, `subagentsHaveThem` (AC-02)
- [x] T003 `FunctionStore`, `Planning`, `PlanState`, `HostApi`, shim, `api.d.ts`, metadata, `AgentDefinition.API`; `FunctionsTest.savedOnceReusedEverywhere`, `whoDecides`, `refusedChanges`, `checkingChangesNothing`; `ApiContractTest`, `ApiReferenceTest` (AC-03, AC-04)
- [x] T004 System prompt section and rule; `FunctionsTest.savedOnceReusedEverywhere`, `subagentsHaveThem` (AC-05)
- [x] T005 `function.changed` in `EventTypes` and `LogFormat`; `/extensions functions`; `TuiTest` (AC-06)
- [x] T006 Examples and `FunctionsTest.theExamplesChain`; `DocsTest` quotes (AC-07)
- [x] T007 Extensions, api reference, user guide, tech-stack, D-112, Q121, roadmap (AC-08)
- [x] T008 `api.stat` and `api.moveFile`; saved rules and rule checks for moves; `FileCallsTest`, `ProjectRulesMoveTest`, `RuleChecksTest.moves` (AC-09)
- [x] T009 Request objects in the shim; `FileCallsTest.requestObjects` (AC-10)
- [x] T010 `{functions, errors}`, `{commands, errors}`, `FunctionRef`, `CommandRef`, found delete scopes, comment descriptions for JS commands; `FunctionsTest`, `ModesAndCommandsTest` (AC-11)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T002 |
| AC-03 | T003 |
| AC-04 | T003 |
| AC-05 | T004 |
| AC-06 | T005 |
| AC-07 | T006 |
| AC-08 | T007 |
| AC-09 | T008 |
| AC-10 | T009 |
| AC-11 | T010 |
