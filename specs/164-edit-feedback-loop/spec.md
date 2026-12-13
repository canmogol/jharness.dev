# Spec 164 — Checks after edits and before done

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

Nothing runs lint, a type check, a compile or the tests after the model edits files; the model has to remember. `postTool` hooks can't hand anything back to the model, and only a `stop(turn)` hook can make it go on (the shipped `guard.js` nags about tests that way). This spec adds a `checks` setting: tool calls that JHarness runs by itself after a step that changed files (`afterEdit`) and when the agent would finish its turn (`beforeDone`), with their failing lines going back to the model. A `postTool` hook may now return `{message}`, which the model reads with the step's result. `/checks` shows the checks and their last results, and turns them off or on for the session.

## Roadmap items

- Checks after edits and before done: `checks.afterEdit` and `checks.beforeDone` run tool calls and hand their failures to the model; `postTool` hooks return a message; `/checks` (D-200, spec 164)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After the agent edits files under `web/`, the web lint runs and the agent fixes what it reports in its next step | User, 2026-12-13 |
| — | The agent doesn't finish while the tests fail; after a few tries it stops and says they still fail | User, 2026-12-13 |
| — | My `postTool` hook tells the agent something about a call's result | User, 2026-12-13 |
| — | I see the checks and their last results, and turn them off for a session | User, 2026-12-13 |

## Design

### The setting

```json
"checks": {
  "afterEdit": [
    {"tool": "npm", "op": "run", "script": "lint", "folder": "web", "paths": ["web/**"]},
    {"tool": "maven", "op": "compile", "label": "compile", "paths": ["**/*.java"]}
  ],
  "beforeDone": [{"tool": "maven", "op": "test"}],
  "subagents": false,
  "maxContinues": 2,
  "outputChars": 4000
}
```

| Key | Meaning | Default and range |
| --- | --- | --- |
| `afterEdit` | Checks after a step that changed files | none; at most 10 |
| `beforeDone` | Checks when the turn would end done | none; at most 10 |
| `subagents` | Subagents run the checks too | false |
| `maxContinues` | Times a failing `beforeDone` makes the agent go on in one turn | 2 (0–5) |
| `outputChars` | Characters of each check's output the model gets | 4,000 (500–30,000) |

An entry is one `api.tool` call: `tool` (a tool's name), then the request's fields as the agent would write them (`op`, `folder`, the tool's own fields). Three keys are the check's own and never reach the tool: `tool`, `label` (the name shown; default the tool, op, string fields and folder: `npm run lint in web/`) and `paths` (globs; the check runs only when a changed path matches one; none means every change). `background` and `waitFor` are refused. A glob without `/` matches the file name at any depth (`*.java`); one with `/` matches the path from the workspace root (`web/**`); `**/` at the start also matches at the root.

### When they run

| Point | Rule |
| --- | --- |
| After a step | The step changed files: a `file.changed` or `folder.deleted` of that agent (writeFile, editFile, moveFile, deleteFile, deleteFolder). Each matching `afterEdit` check runs once, in order, after the step and before its result goes back. A tool run that rewrites files doesn't count |
| Before done | The reply has no code, and files changed since the `beforeDone` checks last ran (or they failed earlier in this turn). All `beforeDone` checks run; if one failed, the agent goes on with their output, at most `maxContinues` times a turn; then the turn ends and JHarness says which still fail (`checks.still_failing`). They run before stop hooks |
| Agents | The main agent; subagents only with `subagents: true` |
| Off | `/checks off` stops them for the session; `/checks on` starts them again (`checks.toggled`) |

A check that couldn't run (the tool isn't there, a refused request, a denied question, a hook's block) is an `error`: it is reported to the model and the user but never makes the agent go on.

### How one runs

Each check is a normal `api.tool` call made in the agent's own isolate, in a fresh context, like a block the agent wrote: the permission engine (and its question in `ask` mode), saved rules, the reviewer, pre- and post-tool hooks, the OS sandbox, the proxy, `timeouts.process` and the output cap all apply, and `api.call`, `permission.decided`, `process.started` and `process.completed` are emitted as usual. Around it JHarness emits `check.started` (`check`, `when`, `tool`, `step`) and `check.finished` (`check`, `when`, `outcome` passed, failed or error, `exitCode`, `timedOut`, `durationMs`, `summary`: the first failing line or the error).

### What the model gets

After the step's result (and in a `beforeDone` continue message):

```
Checks (checks.afterEdit in settings) after this step:
- npm run lint in web/: FAILED (exit 1, 2.1 s)
  Failing lines:
  src/app.ts:3:7 error 'x' is never used
  Last lines:
  ...
- compile: passed (8.2 s)
```

Output that fits in `outputChars` is shown whole. Longer output gives the lines that look like failures first (error, failed, failure, fatal, panic, exception, `[ERROR]`, `FAIL`, `file:line:`), up to half the cap, then the last lines up to the cap, and says how many characters were left out.

### postTool messages

`postTool(call)` may return `{message: "..."}`. The message is added to the result of the step that made the call, under `Hook notes:`, as `[hook] message`: at most 2,000 characters a message, 8,000 a step. `hook.ran` has outcome `message`. `preTool`'s `{block}` and `stop`'s `{continue}` are unchanged.

### Trust

`checks` run tools, so a project's `.jharness/settings.json` sets them only when the project is trusted; an untrusted project's `checks` are ignored and listed with the other ignored keys. Your own settings always can. As with every key, a trusted project's `afterEdit` or `beforeDone` list replaces yours.

### Shown

| Where | What |
| --- | --- |
| TUI | `▸ check npm run lint in web/: failed (exit 1, 2.1 s)` with the first failing line, `passed` dimmed, `error` in red; `▸ checks still fail after 2 tries: maven test` |
| Browser | `check.*` and `checks.*` as step lines, failures in red |
| `/checks` | The checks, when they run, on or off, and each one's last outcome, time and summary |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `checks` parses `afterEdit`, `beforeDone`, `subagents`, `maxContinues` and `outputChars`; refuses an unknown key, a missing or bad `tool`, a missing `op`, `background`, `waitFor`, bad `paths` or `label`, more than 10 entries and values out of range, naming the key |
| AC-02 | An untrusted project's `checks` are ignored and listed; a trusted project's apply; the user's always apply |
| AC-03 | `afterEdit` runs after a step whose agent changed files, once per step, only checks whose globs match; not after a step that changed nothing, nor for another agent's changes; results come after the step's result |
| AC-04 | Output is trimmed to `outputChars`, failing lines first, then the last lines; short output is whole |
| AC-05 | A failing `beforeDone` makes the agent go on with its output at most `maxContinues` times a turn, then the turn ends done and `checks.still_failing` names the checks; a pass ends the turn at once; a turn without changes runs none; errors never make it go on |
| AC-06 | A check is an `api.tool` call through the gate (a denial is an error), hooks see it, and `check.started` and `check.finished` carry `exitCode`, `durationMs` and `summary` |
| AC-07 | Subagents run checks only with `subagents: true` |
| AC-08 | A `postTool` `{message}` is added to the step's result under `Hook notes:`, capped; `preTool` blocks as before |
| AC-09 | `/checks` lists the checks and last results; `/checks off` and `on` toggle them for the session, during a turn too, without waiting for it |
| AC-10 | The TUI and the browser view show check lines; the tmux check `checks` sees a check's line while the prompt takes typing |
| AC-11 | Docs: settings table and a section in the user guide with examples for Maven, Node, Go and Python; `postTool` messages in `extensions.md`; an example settings file; D-200, Q211, the roadmap row |

## Out of scope

- Running checks in parallel, or in the background while the agent goes on.
- Counting files that tools rewrite (formatters, `npm add`) as edits.
- Checks that aren't tool calls (git, MCP, functions).

## Dependencies and assumptions

- Tool definitions, shipped or your own (spec 028), `folder` (spec 150), hooks (spec 034), layered settings and trust (D-043).

## Open questions

None.
