# Spec 079 — Functions the model writes

Status: Done · Phase: After v0.1 · Created: 2026-12-02

## Summary

The model acts by writing JavaScript, but nothing it writes outlives the block: the same file scan, the same grep-and-parse, the same report is written again in every turn and every session. Commands (spec 069) don't help: a command is a prompt or a macro for the user, and its result goes back to the model as a new prompt, not as a value. This spec gives the model a library of functions. It saves one with `api.saveFunction`; every block of every agent then has it as `fn.NAME(...)`. Functions return plain values, so they chain like a shell pipe: `fn.files("src/**/*.java").filter(f => !f.includes("/test/")).slice(0, 10).length`. They can call each other and `api`, and run in the same isolate with the same gate, so a function can do nothing that inline code couldn't.

## Roadmap items

- Functions the model writes once and reuses: saved in the project or the user's folder, loaded into every block as `fn.NAME`, composable (D-112)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The model writes code once and reuses it through the API instead of generating it again | User request, 2026-12-02 |
| — | Functions compose and chain, like `ls`, `grep`, `head` and `wc` in a pipe | User request, 2026-12-02 |
| — | Commands stay mine; the model gets its own way to reuse code | User decision, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A function is a file `NAME.js` in `.jharness/functions/` (the project's, loaded only when the user trusts it) or `~/.jharness/functions/` (the user's). Its first line is a `//` comment that describes it; the rest declares `function NAME(...)`. `NAME` is a JavaScript name: a lower-case letter, then letters and digits, at most 40. A project function hides a user one with the same name. At most 16 KB a file and 50 functions; files past that, and files that don't parse or don't declare the function, are listed with the reason and not loaded. |
| AC-02 | Every block of the main agent and of every subagent has `fn`, a frozen object with one property per loaded function. A function's file runs the first time the block uses it, so unused ones cost nothing but a parse; a function that fails to load throws `fn.NAME failed to load: …` when used, and a name that isn't saved throws `there is no fn.NAME`. Functions call each other as `fn.OTHER` and the api as `api`, under the same gate, hooks and limits as the block. |
| AC-03 | `api.functions()` returns each function's `name`, `scope`, `description`, `signature` (its `function NAME(…)` line) and `path`, and each file that didn't load with its `error`. |
| AC-04 | `api.saveFunction({name, description, code, scope})` creates or replaces a function; `api.deleteFunction(name \| {name, scope})` deletes one. The request is checked first, as loading would (the code runs once in an isolate where every change is refused). A project function (`scope: "project"`, the default) is decided like a file write: `accept-edits` and `auto` allow it, `ask` asks with the path and the whole file, a saved project rule may allow it, plan mode refuses it. Only a trusted project saves project functions. A user function (`scope: "user"`) always asks, as commands do. A saved function is in `fn` from the next block on. |
| AC-05 | The system prompt lists the loaded functions (`fn.NAME(params) — description`) and says to save code worth reusing and to use `fn` before writing the same code again. A subagent's prompt lists them as they are when it starts. |
| AC-06 | Each change publishes `function.changed` (`name`, `scope`, `change`). `/extensions functions` lists the functions and the files that didn't load. A custom agent's `tools` list can name `functions`, `saveFunction` and `deleteFunction`. |
| AC-07 | `examples/.jharness/functions/` has `files`, `matches` and `lines` (the api's file list, grep matches and a file's lines as plain values); a test loads them and chains them with array methods, as `docs/extensions.md` shows. |
| AC-08 | Docs are updated: extensions (a Functions section), api reference, user guide, tech-stack limits, D-112, Q121, roadmap. |
| AC-09 | `api.stat(path)` returns `path`, `exists`, `type` (`file`, `folder`, `link`, `other` or null), `bytes` for a file and `modified`; it is a read, and a missing path is a result, not an error. `api.moveFile(from, to)` moves or renames one file of at most the undo limit: the source is checked as a delete and the target as a write, the target must not exist, and the question shows `move FROM to TO (N bytes)`. It is a `WRITE`: modes decide it like a write; saved rules allow it only when they allow writing both paths, and an "always" saves no rule. `/undo` brings both paths back; `file.changed` is published for each, the source's with `movedTo`. The rule checks check the source as a delete and the target as a write. |
| AC-10 | Each file method also takes one request object: `readFile({path, fromLine, lines})`, `readBytes({path, …})`, `writeFile({path, content})`, `editFile({path, oldText, newText})`, `deleteFile({path})`, `deleteFolder({path})`, `moveFile({from, to})`, `stat({path})`, `stopAgent({name})`. An unknown field is an error naming the fields it takes. The old forms still work. |
| AC-11 | `api.functions()` returns `{functions, errors}` and `api.commands()` returns `{commands, errors}`, the errors being files that didn't load (`path`, `error`). `deleteFunction` and `deleteCommand` take a `FunctionRef` or `CommandRef` (`{name, scope?}`) or a name; without a scope they find the file in the project, then in the user's folder. A JS command's first-line `//` comment describes it when no `const description` does. |

## Out of scope

- **Running commands from the model.** Commands stay the user's (the user's decision).
- **Agents the model writes, and continuing subagents.** Spec 080.
- **An api that returns objects instead of JSON strings.** It would change every call the model already knows (D-005); functions return values instead. A roadmap item. It wouldn't be faster: the value crosses the isolate boundary as a string either way, and the parse moves from the model's code into the shim.
- **Continuing a finished subagent.** Spec 080.
- **Sharing functions between projects other than through the user's folder,** and versions or tests for functions.
- **Undo for a saved function.** As for commands: a project function shows its diff when asked; the file is in the project's git.

## Dependencies and assumptions

- D-005, D-007, D-074, D-102; specs 025 (helpers), 035, 069.
- GraalJS caches a parsed source per engine, so loading the same functions in each block costs little after the first.

## Open questions

None. The user asked for reusable, composable functions on 2026-12-02, chose commands for users only, the split into 079 and 080, and project saves decided like a file write. In the review of PR #144 the user asked for AC-09 to AC-11: the missing file calls, one request object per method, lists apart from their errors, named refs with a found scope, and comment descriptions for JS commands.
