# Plan 221 — Code without its opening line

Spec: `spec.md` · Status: In progress · Created: 2026-12-25

## Approach

- One place decides what a reply is: code to run, code that didn't run, or an answer. The loop and the stop reason both use it.
- Tests first, run red.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | The code runs in the isolate as any block; every `api` call goes through permissions | Yes |
| III Untrusted | No change to policy, limits or context lifetime | Yes |
| IV No shell | No process | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | More replies run as code, none with more rights than a js block has | Yes |
| VIII Events | New fields on `loop.code`, `loop.nudged`; a new stop reason | Yes |
| IX Native first | Plain JDK | Yes |
| X Tested | Each case has a test that failed first | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| What runs without its opening line; what didn't run | `JsBlocks` |
| Two reminders, `no_action` | `AgentLoop`, `TurnResult` |
| Subagents | `SubagentRunner`, `api.d.ts` |
| Terminal, headless and automatic turns | `Tui`, `EventPrinter`, `LogFormat`, `HeadlessResult`, `Main` |
| Viewer | `app.js` |
| Schema | `contracts/events/events.schema.json`, `EventTypes` |
| Decision | D-265, which amends D-116 |

## What can go wrong

| Case | Answer |
| --- | --- |
| An explanation with an example that lost its opening line | It would need `api` calls and end with the fence; each call is still decided by permissions |
| A reply cut at the token limit | It has no closing fence, so nothing new applies |
| Prose with an apostrophe or a colon above the code | Lines that read as words are left out; the code below them runs |
| A statement above the first line that starts like code | A reminder: the rest alone would do half of it |
| An answer that shows the user's own `api` client | Only the methods in `api.d.ts` count, and no block in another language |
| A long reply built to make the patterns slow | Every pattern stays linear, as spec 160 asks; a test with a long line |
| A model that never gets the form right | Two reminders, then the turn ends; no loop |
| Checks and stop hooks after the last reply | They run for `done` only |
| The code isn't shown as code while it streams | The terminal and the viewer mark the step as run without its opening line |

## Checks

- [ ] Full tests on Linux; the modules touched on macOS
- [ ] The `spotbugs` and `lint` jobs' commands
- [ ] Terminal and browser checks on Linux and macOS
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| Scripts that expect exit code 0 | Only when code was left unrun, where nothing was done |
