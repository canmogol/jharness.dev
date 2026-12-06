# Tasks 093 — Dev servers you can open

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `serves` in `ToolDefinition` (user-only, range, `describe`); shipped `spring-boot:run`; `ToolDefinitionTest` (AC-01)
- [x] T002 `Grants.serves`, Seatbelt rules, bubblewrap bind and bridge start; `ChildSandboxTest` (AC-03, AC-04)
- [x] T003 `ProxyBridge --serve`, `PortForward`, `ArchitectureTest` (AC-03)
- [x] T004 `ProcessRunner` and `BuildOperations`: socket folder, listener life, `serves` and `url`; summary in `HostApi`; `BackgroundProcessesTest`, `BackgroundProcessApiTest` (AC-02, AC-03)
- [x] T005 TUI start line and `/processes`; `TuiTest` (AC-05)
- [x] T006 Full build on Linux and macOS; constitution, D-126, Q137, roadmap, user guide, extensions, `api.d.ts`, `docs/api.md` (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T004 |
| AC-03 | T002, T003, T004 |
| AC-04 | T002 |
| AC-05 | T005 |
| AC-06 | T006 |
