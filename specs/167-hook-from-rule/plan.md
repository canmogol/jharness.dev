# Plan 167 — Hooks from prose rules

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- `HookFromRule` (agent module, pure apart from the isolate it is given): `rules` reads list items and sentences from instruction files; `prompt` is the turn's text; `parse` reads the reply's `hook` and `json` blocks; `test` loads the file with `HookRunner`'s probe and calls `preTool` per case with `HookRunner.preToolInput` and `HookRunner.callJs`, the same code a real call uses.
- `Session`: `instructionRules`, `projectHookProblem`, `draftHook` (parse, the free name, `hook.proposed`, the test in a `subagent`-profile isolate with a gate that refuses everything, `hook.tested`), `hookQuestion` (a `CONFIG` operation with the whole file), `saveHook` (trust again, `writeHook`, `hook.saved` or `hook.declined`).
- TUI: `/hook-from-rule` in `CommandRouter` and `TuiCommands.hookFromRule` (list, pick, `--project` check); `Tui.draftHook` runs the turn, the test and the question on the worker through `startJob` (the old `startCompact` body, now shared), so the prompt stays live and the question is held and taken as other main-agent questions are. `COMMANDS` now reads command names with `-`.
- Browser: `jharnessHookStep` gives the four events' step lines.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new process or dependency | Yes |
| II Host owns side effects | The model only replies with text; the host writes the file, after the user's yes | Yes |
| III Untrusted | The drafted hook runs in a fresh `subagent`-profile isolate with the configured limits, a fresh context per case, one thread; its `api` calls are refused | Yes |
| IV No shell | No process is started | Yes |
| V Proxy | No network traffic | Yes |
| VI Strings | The hook gets the JSON input a real hook gets; its result comes back as JSON text | Yes |
| VII Safe by default | Nothing written without a yes; never over a file or through a link; project hooks only in a trusted project; a failing hook isn't offered; hooks still load only at start | Yes |
| VIII Events | `hook.proposed`, `hook.tested`, `hook.saved`, `hook.declined` | Yes |
| IX Native first | No dependency; GraalJS as today | Yes |
| X Tested | `HookFromRuleTest` (rules, reply, pass, fail, throw, limit, refused api, no, yes then load, name taken, trust, link), `TuiHookFromRuleTest`, `ViewerHookStepsTest`, the tmux check | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Rules, prompt, reply, test | `jharness-agent/.../HookFromRule.java`, `HookRunner.java` (`probeJs`, `callJs`, `preToolInput`) |
| Session API | `jharness-agent/.../Session.java` |
| Events | `jharness-events/.../EventTypes.java`, `jharness-cli/.../LogFormat.java` |
| TUI | `CommandRouter`, `TuiCommands`, `Tui` (`HELP`, `draftHook`, `startJob`), `Completion` |
| Browser | `jharness-web/.../app.js` (`jharnessHookStep`) |
| Checks | `scripts/tui-tmux-check.py` (`hook-from-rule`) |
| Docs | `docs/extensions.md`, `docs/user-guide.md`, `docs/manual-checks.md`, `README.md`, `guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-agent,jharness-cli -am test`
- [x] `ruff check scripts/`
- [x] `scripts/tui-tmux-check.py --only hook-from-rule` at 80x24, 120x40, 50x16 on a native build (Linux)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The model puts the hook in a `js` block, which runs | The prompt says `hook`; a reply without a `hook` block is named and nothing is saved; a `js` block runs in the agent's own sandbox under the gate, as any block |
| A spinning hook stalls the test | The sandbox CPU limit ends it; the rest of the cases are skipped, so one limit is the longest wait |
| A hook saved over the user's own | Names are taken with `-2`…; the file is created new, so a race fails instead of replacing |
| The project's hooks folder is a link out of the project | Each folder is checked for a link before the write |
