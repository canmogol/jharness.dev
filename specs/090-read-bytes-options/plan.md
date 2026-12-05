# Plan 090 — Arguments that aren't dropped

Spec: `spec.md`

## Approach

- **Merge (AC-01).** The shim in `AgentIsolate` gains `merged(name, request, options)`: no options returns the request; otherwise each option must not repeat a field with another value, nor be `path`. `readFile` and `readBytes` merge before splitting the path from the rest; the host checks the fields as before.
- **Alone (AC-02).** `alone(name, request, extra)` throws when an argument after the request object is defined. `writeFile`, `editFile` and `moveFile` call it before `only`.
- **Docs.** The signatures already allow options after a request object; the error messages say the rest, so `api.d.ts` and the prompt don't change. D-123; Q134; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | No change to what runs; the host checks the merged fields | Yes |
| III Untrusted | The shim runs in the isolate as before; no new host access | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Still strings across the boundary | Yes |
| VII Safe by default | A dropped argument could read or write other than meant; now it errors | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `FileCallsTest.nothingAfterARequestObjectIsDropped` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] CI on all targets
