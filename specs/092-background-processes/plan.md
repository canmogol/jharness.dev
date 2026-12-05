# Plan 092 — Background processes

Spec: `spec.md`

## Approach

- **Runner (AC-01, AC-03).** `ProcessRunner.startBackground` starts the child like `run` (same checks, sandbox, environment and `process.started`) and returns a `Background`: one thread reads stdout and stderr into a buffer that keeps the latest characters, replacing secrets as they arrive and holding back only an end that a secret starts with; `onExit` publishes `process.completed` under the starting agent and runs a callback. `stop()` kills the tree and waits for that.
- **Registry (AC-01 to AC-03).** `BuildOperations` shares its preparation (`prepare`) between `run` and `startBackground`, numbers processes `p1`, `p2`, …, checks `processes.max`, and serves `processesJson`, `processOutput`, `stopProcess`, `stopAll` and `close`. One instance serves the main agent and its subagents.
- **Api (AC-01, AC-02).** `HostApi.tool` takes `background` and `waitFor` off the request before the tool's own checks, and asks as `Kind.BUILD`; `processes` and `processOutput` are reads; `stopProcess` is session state (`Kind.SESSION`). The shim, `api.d.ts` (`ProcessesJson` and `ProcessOutputJson` behind `api.help`), the reachability metadata and the contract counts follow.
- **Session (AC-04, AC-05).** `Session` sets the limits from `processes`, adds an agent note when one ends by itself (spec 091's notes), and closes `BuildOperations` first in `close()`. `Tui` adds `/processes` and the two event lines; `LogFormat` shows the new fields.
- **Settings (AC-03).** A `processes` section: `max`, `outputChars`.
- **Docs.** User guide (tools, settings), README and the in-app guide, `docs/api.md`; D-125; Q136; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The host starts, reads and stops each process; the agent only calls the api | Yes |
| III Untrusted | No isolate change; strings only | Yes |
| IV No shell | Only tool definitions' typed operations, through `ProcessRunner`; shells stay refused | Yes |
| V Proxy | The same sandbox and proxy route as a foreground run; no listener is opened to the host | Yes |
| VI Strings | New calls take and return JSON strings | Yes |
| VII Safe by default | Asked like a tool run; a limit on how many run; all stop with the session | Yes |
| VIII Events | `process.started` and `process.completed` carry the id; the start is an approved call | Yes |
| IX Native first | No dependency; three new host methods in the reachability metadata | Yes |
| X Tested | `BackgroundProcessesTest` (real sandbox), `BackgroundProcessApiTest`, `TuiTest.processesCommand` | Yes |
| XI Spec first | Every task traces to an AC; D-029 changed with the user's request | Yes |

## Checks

- [x] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] CI on all targets
