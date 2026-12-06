# Tasks 096 — More dev servers, on a port the agent can choose

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `serves` naming an integer field in `ToolDefinition`, with its checks and `describe`; `ToolDefinitionTest.anOperationMayServeThePortInAField` (AC-01)
- [x] T002 `BuildOperations.port` for the start and the question; `BackgroundProcessApiTest.aServerOnThePortTheAgentChose` (AC-03)
- [x] T003 Shipped Maven, Gradle and npm operations; `BuildOperationsTest.shippedServersListenOnTheChosenPort`, `ToolsFlowTest` (AC-02)
- [x] T004 `api.d.ts`, `docs/api.md`, user guide, extensions, D-129, Q140, note on D-126, roadmap (AC-04)
- [x] T005 Full build on Linux and macOS (AC-01 to AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005 |
| AC-02 | T003 |
| AC-03 | T002 |
| AC-04 | T004 |
