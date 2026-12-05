# Spec 092 — Background processes

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

Every process JHarness started had to end within its timeout (D-029), so the agent couldn't keep a watch mode or a long build running while it worked. Now `api.tool(name, {op, ..., background: true})` starts a tool operation that keeps running, asked and sandboxed like any tool run. The agent reads its output, stops it, and is told when it ends by itself; the user lists and stops them with `/processes`; all of them stop when the session ends.

A server started this way is reachable only inside its sandbox: on Linux the sandbox has its own loopback, and on macOS only Gradle may use loopback (D-050). Reaching a dev server from the browser or `api.http` would need a way past the proxy (Article V), which this spec doesn't add.

## Roadmap items

- Long-lived background processes (dev servers, watch modes) (D-125)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent starts a watch mode or a long build and goes on working while it runs | Roadmap, after v0.1; the user asked for it, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `api.tool(name, {op, ..., background: true})` checks the call as a tool run does, asks with "in the background" in the summary, starts the operation in the OS sandbox through `ProcessRunner`, and returns `{id, tool, op, agent, status, exitCode, durationMs, outputChars, output}` at once. With `waitFor` (1–200 characters) it returns once the output contains that text (`matched: true`), the process ends, or `timeoutMs` passes; the process keeps running. `waitFor` without `background`, or a `background` that isn't a boolean, is an error. |
| AC-02 | `api.processes()` lists the session's background processes; `api.processOutput({id, from})` returns the latest output, or from an offset with `next` to go on and `skipped` for what is no longer kept; `api.stopProcess(id)` stops it and every process it started. Unknown ids and fields are errors that name the known ones. |
| AC-03 | At most `processes.max` (4; 0–16) run at once; each keeps its last `processes.outputChars` (200,000) characters. The proxy password never shows in the output, even split across two reads. |
| AC-04 | When one ends by itself, the agent that started it gets a note with its id, command and exit code, with its next code result or turn. `process.started` and `process.completed` carry `process` (the id), `background` and `stopped`; the TUI shows the start and the end. |
| AC-05 | `/processes` lists them (id, command, agent, status, time); `/processes stop ID|all` stops them; Tab offers `stop` and the running ids. Closing the session stops them all before its proxy and temp folder go. |
| AC-06 | Tests cover AC-01 to AC-05; the full build passes on Linux and macOS; docs: user guide, README, `docs/api.md`, D-125 (changing D-029), Q136, roadmap. |

## Out of scope

- **Reaching a server in the sandbox** from the browser or `api.http` (see the summary).
- **Background git, MCP or model calls.** Only tool operations.
- **Keeping processes across `--resume`.** They end with the session.

## Dependencies and assumptions

- D-029 (changed), D-028 (timeouts), D-050 (loopback), D-067 (tool definitions), spec 091 (notes to an agent).

## Open questions

None.
