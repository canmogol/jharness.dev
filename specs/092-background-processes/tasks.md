# Tasks 092 — Background processes

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 `ProcessRunner.startBackground` and `Background`: buffer, secrets, exit event, stop; `BackgroundProcessesTest` (AC-01, AC-03)
- [x] T002 `BuildOperations`: `prepare`, the registry, `waitFor`, the limit; `BackgroundProcessesTest` (AC-01 to AC-03)
- [x] T003 `HostApi`: `background`, `waitFor`, `processes`, `processOutput`, `stopProcess`; shim, `api.d.ts`, reachability, counts; `BackgroundProcessApiTest` (AC-01, AC-02)
- [x] T004 `processes` settings; `Session` limits, exit notes and close; `BackgroundProcessApiTest` (AC-03 to AC-05)
- [x] T005 `/processes`, Tab, event lines, `LogFormat`; `TuiTest.processesCommand` (AC-04, AC-05)
- [x] T006 Full build on Linux and macOS; user guide, README, in-app guide, `docs/api.md`, D-125, Q136, roadmap (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T002, T003 |
| AC-02 | T003 |
| AC-03 | T001, T002, T004 |
| AC-04 | T004, T005 |
| AC-05 | T004, T005 |
| AC-06 | T006 |
