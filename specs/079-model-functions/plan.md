# Plan 079 — Functions the model writes

Spec: `spec.md`

## Approach

- **Loading (AC-01).** `FunctionLibrary` (`jharness-agent`) reads `NAME.js` from `~/.jharness/functions/` and, in a trusted project, `.jharness/functions/`, the project's last so it hides the user's. `parse` checks the name, the `//` description line and a `function NAME(` declaration, and takes the signature from that line. Files over 16 KB, past 50 functions, or failing a check go to `errors()`. A stamp of each folder's names, sizes and times decides when to read again.
- **`fn` (AC-02).** `AgentIsolate.useFunctions(Supplier<List<FunctionSource>>)`. Each run evaluates a small registry, then each function as its own source `fn/NAME.js`: `(() => { CODE; return typeof NAME === 'function' ? NAME : undefined; })`. A source that doesn't parse is registered as broken. `seal()` returns a frozen object whose getters run the maker on first read and cache the function; a failure throws `fn.NAME failed to load: …`. `fn` is bound before the custom agent's helpers and the block. The main isolate and each subagent's isolate (`SubagentRunner.useFunctions`) get `library::sources`.
- **The api (AC-03, AC-04).** `HostApi.functions`, `saveFunction`, `deleteFunction`, through `Planning.functions`, `functionChange` and `applyFunctionChange`, which `PlanState` hands to a `FunctionStore`. `FunctionStore.check` validates fields, name, scope, trust, size and the count, parses the file as loading would, and runs the code once through a `Checker`: an isolate with services that deny every change and have no hooks, returning `typeof NAME`. The change goes to the gate as `WRITE` (project: path, text, diff) or `CONFIG` (user: path, text). `apply` checks again, writes atomically through a temp file, refuses links, and publishes `function.changed`. The shim, `api.d.ts`, the native reachability metadata and `AgentDefinition.API` gain the three methods.
- **Prompt (AC-05).** `FunctionLibrary.prompt()` adds "# Your functions" to the main and subagent system prompts; `system-prompt.md` gets one rule on saving and using functions.
- **Events and TUI (AC-06).** `EventTypes` and `LogFormat` register `function.changed`. `/extensions functions` (and Tab) lists `fn.NAME(params) — description (path)` and the files that didn't load.
- **Examples (AC-07).** `examples/.jharness/functions/files.js`, `matches.js`, `lines.js`; `docs/extensions.md` quotes two, and a test chains all three.
- **File calls (AC-09).** `HostApi.stat` (READ; `FilePolicy.read`, so denied paths fail) and `HostApi.moveFile` (WRITE; `FilePolicy.delete` for the source, `FilePolicy.write` for the target; refuses folders, missing sources, the same file, an existing target and files over `Checkpoints.MAX_BYTES`). The move writes the target through `change` and removes the source through `remove`, so the turn's checkpoint covers both. `ProjectRules.ruleFor` returns null for a move (detail has `from`), and `allows` needs write rules for both paths. `RuleChecks` checks a move's source as a delete and its target as a write. Shim, `api.d.ts`, metadata and `AgentDefinition.API` gain both.
- **Request objects (AC-10).** Shim only: each file method checks for an object and its fields, and calls the host as before.
- **Lists and refs (AC-11).** `FunctionStore.list` and `CommandStore.list` return `{functions|commands, errors}`. Both stores pick a delete's scope when none is given. `CommandRunner` reads a first-line comment when `description` is empty. `api.d.ts` names `FunctionRef`, `CommandRef`, `ReadFileRequest` and `ReadBytesRequest`.
- **Docs (AC-08).** Extensions (Functions section, table, counts), `docs/api.md` (regenerated), user guide, tech-stack, D-112, Q121, roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The host writes the function files after the gate's yes; functions reach the world only through `api` | Yes |
| III Untrusted | Functions run in the block's own isolate (`UNTRUSTED` policy and host access, one thread, same limits); the save check runs in a fresh isolate with changes denied | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | The three methods take and return strings; function sources are strings evaluated in the guest | Yes |
| VII Safe by default | Project functions load only in trusted projects; a project save is a gated write, a user save always asks; functions add no power over inline code | Yes |
| VIII Events | New `function.changed` | Yes |
| IX Native first | No dependency; three host methods added to the reachability metadata | Yes |
| X Tested | Loading, lazy runs, broken files, limits, trust, gate decisions per mode and scope, refusals, the check, subagents, examples; stat, moves with undo, saved rules and rule checks for moves, request objects, lists, refs | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn install` on Linux
- [x] `mvn install` on macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| A function's text closes the wrapper and runs at block start | It runs in the same sandbox and gate as the block; only laziness is lost |
| Many functions slow every block | 50 files of 16 KB at most; parses are cached per engine; files run only when used |
| A repository ships functions that steer the model | They load only after the user trusts the project, like its commands and hooks |
| The prompt grows with each function | One line each; at most 50 |
| A saved write rule lets a move delete another file | A move needs rules for both paths and never saves one |
