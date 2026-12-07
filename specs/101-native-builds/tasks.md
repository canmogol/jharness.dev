# Tasks 101 — Native builds in the sandbox

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 Private `/tmp` in `ChildSandbox.bubblewrapArgs`, the socket's folder read-only, a program's folder and argument paths under `/tmp` read-only, the probe on `.jharness/`; `ChildSandboxTest` with the home outside `/tmp`; test CA files next to the proxy socket; security worlds in `/var/tmp` on Linux (AC-01)
- [x] T002 `userTemp` in `ToolDefinition`, `Grants.withUserTemp`, `BuildOperations.grants(d, op, caches)`, `process.started`; shipped `native` and `nativeCompile`; `ToolDefinitionTest`, `BuildOperationsTest` (AC-02)
- [x] T003 The user's temp folder in the Seatbelt profile and its limits; `ChildSandboxTest` (AC-03)
- [x] T004 D-134, Q145, roadmap, user guide, extensions (AC-05)
- [x] T005 Full build on Linux and macOS; a native build of `jharness-model-helper` through JHarness on both (AC-01, AC-03, AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T005 |
| AC-02 | T002 |
| AC-03 | T003, T005 |
| AC-04 | T005 |
| AC-05 | T004 |
