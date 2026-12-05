# Plan 088 — Readable /extensions

Spec: `spec.md`

## Approach

- **Width (AC-01).** `Table.render` gives the room a table doesn't use to the description column, so every table is `width - 1` wide.
- **Model (AC-02).** `Session.extensions("agents")` returns four columns: name, description, model, where. The model is `AgentDefinition.model()`, or the session's profile marked as inherited, as `SubagentRunner` picks it.
- **Headings (AC-03).** The kinds become an `ExtensionKind` record (name, title, use, headers, none). Each prints a blank line, then `Styler.heading(title)` and `Styler.dim(" · " + use)`.
- **Docs.** User guide; D-121; Q132; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | Display only | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | No api change | Yes |
| VII Safe by default | Agent names, descriptions and models are escaped in table cells, as before | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency | Yes |
| X Tested | `TableTest.everyTableIsAsWideAsTheTerminal`, `TuiTest.agentCommandAndBanner` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets
