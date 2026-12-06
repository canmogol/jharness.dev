# Plan 096 — More dev servers, on a port the agent can choose

Spec: `spec.md`

## Approach

- **Definition (AC-01).** `ToolDefinition` reads a string `serves` as a field name, after the op's args: the field must be an integer within 1024–65535, have a default or be required, and appear in the args. `servesField(op)` returns it; `describe()` shows `{field, from, to, default}`.
- **Port (AC-03).** `BuildOperations.port(tool, req)` returns the fixed port, or the checked field value or its default. `startBackground` and `serving` use it, so the grants, forward, question and JSON follow (spec 093's code, unchanged).
- **Shipped (AC-02).** `maven.json`, `gradle.json` and `npm.json` gain the operations and a `port` field each.
- **Docs (AC-04).** `api.d.ts`, `docs/api.md`, user guide, extensions, D-129, Q140, a note on D-126, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change | Yes |
| II Host owns side effects | The host checks the port against the user's range and opens the forward | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Typed fields only; the port is an integer checked against min and max | Yes |
| V Proxy | Unchanged from D-126: inbound to one declared port; the range is the user's own file's | Yes |
| VI Strings | JSON only | Yes |
| VII Safe by default | User-only key; the question names the URL; range kept small in the shipped files | Yes |
| VIII Events | `process.started` carries `serves`, as before | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `ToolDefinitionTest`, `BuildOperationsTest`, `BackgroundProcessApiTest` (a real server on the chosen port), `ToolsFlowTest` | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
