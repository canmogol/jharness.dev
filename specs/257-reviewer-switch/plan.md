# Plan 257 — `/reviewer on|off`

Spec: `spec.md` · Status: Done · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, III, VI | Nothing new: Laya's process starts as it does at the opening | Yes |
| II | The switch is host code; no `api` call reaches it | Yes |
| IV | `on` may start the local reviewer's mode of `jharness`, through the runner with the same arguments and sandbox | Yes |
| V | A server's reviewer goes through the proxy; its address is allowed as at the opening, not when offline | Yes |
| VII | The reviewer still only tightens. Without its scores the mode, the saved rules and the rule checks decide. Only the user switches it | Yes |
| VIII | `reviewer.toggled`; `/reviewer` reads the state from the log | Yes |
| IX | No package | Yes |
| X | Tests for each criterion; AC-03 compares every mode and kind with a session without a reviewer | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Whether the model scores: a field that `decide` reads once for each change, before it asks | `src/security/permissions.ts` |
| The switch, and starting a reviewer that the settings name | `src/agent/sessionreviewer.ts`: `ReviewerSwitch`; the opening uses the same start |
| Each agent's latest request, kept from the session's first turn on | `src/net/decisionreviewer.ts`: `requestsOf`, handed to the reviewer |
| The proxy's rule for the server; none is needed for the local one | `src/agent/sessionnetwork.ts`: `startProxy` asks for the reviewer's settings at each load of the rules |
| The command, its help and Tab | `src/cli/commands.ts`, `helptext.ts`, `completion.ts`, `reviewerstatus.ts` |
| Events | `src/events/eventtypes.ts`, `eventlevel.ts`, `contracts/events/events.schema.json`, `assets/web/app.js` |

## What could go wrong

| Risk | Answer |
| --- | --- |
| Without scores a change is allowed that the mode would ask about, as `decide` allows at once for a saved rule | Only a saved rule returns early; the comparison of AC-03 |
| Plan mode or a config change slips through | The same comparison |
| The agent switches it: through the model's text, a command file, a plugin's action, a browser message | None of them is read as a typed command; tests for the browser and for a command file whose text is `/reviewer off` |
| A reviewer started in the middle of a turn doesn't know the request, so that every rule check asks | `requestsOf` listens from the opening on; a test |
| `on` fails half-way and leaves the proxy with a rule, or the engine with a reviewer that has no key | The key comes first, then the proxy's rule, taken back when the rules can't be read; then the reviewer |
| Laya's process outlives a session that started it with `on` | Closing asks the switch for the process that runs then; a test |
| The key reaches the body log | It is added to the log's secrets before the first request; a test |
