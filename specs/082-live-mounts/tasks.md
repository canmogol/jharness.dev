# Tasks 082 — Mounts without a restart

Spec: `spec.md` · Plan: `plan.md`

- [x] T001 Live mounts in `FilePolicy`; `MountStore` check, add, remove, list, save; notes; `MountsTest.theUserMountsAndUnmounts`, `checks`, `untrustedProjects` ; reads through links find their mount, `FilePolicyTest.mountsAreFoundThroughLinks` (AC-01, AC-02, AC-04)
- [x] T002 `/mount`, `/unmount`, Tab, help; `TuiTest.mountAndUnmount`, `commandsComeFromTheHelp` (AC-03)
- [x] T003 `api.requestMount`, the error hint; shim, `api.d.ts`, metadata; `MountsTest.theModelAsks`, contract tests (AC-05)
- [x] T004 Full build on Linux and macOS; user guide, api reference, D-115, Q126, roadmap (AC-06)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001 |
| AC-02 | T001 |
| AC-03 | T002 |
| AC-04 | T001 |
| AC-05 | T003 |
| AC-06 | T004 |
