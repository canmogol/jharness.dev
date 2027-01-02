# Extending JHarness

JHarness loads nine kinds of extension from plain files. Each kind has a working example in [`examples/`](../examples), and tests load every example, so the files shown here run as they are. The [user guide](user-guide.md) covers using JHarness; the [`api` reference](api.md) lists what agent code can call.

| Kind | Yours | A project's (once trusted) | Can do |
| --- | --- | --- | --- |
| [Custom agents](#custom-agents) | `~/.jharness/agents/NAME/` | `.jharness/agents/NAME/` | Add instructions and helpers; narrow the `api`, steps and mode |
| [Slash commands](#slash-commands) | `~/.jharness/commands/` | `.jharness/commands/` | Send a prompt, or run `api` calls and print |
| [Functions](#functions) | `~/.jharness/functions/` | `.jharness/functions/` | Give the agent's code reusable functions, `fn.NAME` |
| [Skills](#skills) | `~/.jharness/skills/NAME/` | `.jharness/skills/NAME/` | Give the agent instructions, helpers and files for a kind of task, read when it needs them |
| [Hooks](#hooks) | `~/.jharness/hooks/` | `.jharness/hooks/` | Block calls, see results, make the agent go on |
| [Plugins](#plugins) | `~/.jharness/plugins/NAME/` | `.jharness/plugins/NAME/` | Follow the session's events, show rows under the input and a browser pane, offer actions |
| [Tool definitions](#tool-definitions) | `~/.jharness/tools/` | `.jharness/tools/` | Let the agent run a build tool with typed options |
| [MCP servers](#mcp-servers) | `mcp` in `~/.jharness/settings.json` | Never | Give the agent another server's tools |
| [Status line script](#status-line-script) | `~/.jharness/statusline.js` | Never | Write the status line |

Rules that hold for all of them:

- **They only narrow.** None can approve an action. Whatever they let through still asks as usual.
- **Agent code is sandboxed.** JavaScript in agents, commands, functions, skills' helpers, hooks, plugins and the status line runs in a locked process of its own, with limits, and reaches the world only through `api`. Each `api` call there goes through the same permission checks.
- **Projects need trust.** A project's files load only after you trust it, and the trust question lists its tools, hooks, skills and plugins. A project can't add MCP servers or a status line. Its `.jharness` and what is in it must be real folders and files: nothing loads through a link (D-263).
- **Your files stay yours.** In `~/.jharness`, a file or its folder that others can write, or that someone other than you or root owns, doesn't load, whatever its kind (D-215; MCP servers live in `settings.json`); JHarness says why: `others can write it or its folder; run chmod o-w on them` or `NAME belongs to OWNER, not you; only files you or root own load: run chown on it`. Group write is allowed, so a team can share folders through a group.
- **Names.** File and folder names are the extension's name: `review.md` is `/review`, `agents/reviewer/` is `--agent reviewer`.

**On the deny list.** An agent, command, function or skill whose own file or folder the deny list names (`files.deny`, your `protected-files` and what is always protected) doesn't load: `/extensions` says so, and nothing the agent reads names it. Write its path inside the folder of its kind, such as `reviewer`, `reviewer/SKILL.md` or `deploy.md`, or, for a project's, its path in the workspace, such as `.jharness/skills/reviewer`; your own in `~/.jharness` have only the first. Only your own `files.deny` and `protected-files` count for your own definitions; a project's list counts for the project's. `/extensions` says whose list it was. A leading `/` or `./` starts at the workspace's top, so `/reviewer` turns no definition off. Only files it has count: `*.js` turns off a skill with a `helpers.js` and leaves one without. A list that names `.jharness` or the folder of a kind as a whole, with nothing or only stars after it (`.jharness/skills/**`, `.jharness/skills/*.*`), turns nothing off. The agent can't save or delete a file the list names here either; when you have one of the same name as a project's on the list, a call without a `scope` is about yours. Tool definitions, hooks and plugins on the list still load, but the agent can't save such a plugin.

## Custom agents

A custom agent is a folder with up to three files. In `~/.jharness/agents/`, an agent whose files or folders others can write, or that someone other than you or root owns, isn't used: starting it says why (`chmod o-w` or `chown` fixes it). Start one with `jharness --agent NAME`, or in the background on a task with `/a-NAME TASK` (its reply goes to you, not the main agent); `/extensions agents` lists them, and the main agent can run one as a subagent with `api.spawnAgent({task, agent: "NAME"})`.

| File | Holds |
| --- | --- |
| `agent.json` | `description` (required), and optionally `model` (a profile name), `tools` (the `api` methods it may call; `readContext`, `help` and `oldResult` are always allowed), `maxSteps` and `mode` (`plan`, `ask`, `accept-edits` or `auto`; `"plan": true` means `"mode": "plan"`). The mode only makes things stricter: the agent runs in the stricter of it and your mode, and as the session's agent it can't be changed |
| `prompt.md` | Instructions added to the system prompt |
| `helpers.js` | Functions defined before every block the agent runs |

The agent can write custom agents too: `api.saveAgent({name, description, prompt, helpers, model, tools, maxSteps, mode, scope})` writes the folder in the project (only a trusted one) or, with `scope: "user"`, in `~/.jharness/agents/`. The request is the whole agent, so a field it leaves out is removed. You always see [the whole change](#the-question-before-a-save) and answer yes or no; no mode or saved rule skips the question. Its last line names the model, the mode, the number of steps, whether its `helpers.js` runs in its blocks, and every `api` method that the agent gets, or what it gains when it is there already. The agent can't give a custom agent more `api` methods than it has itself. `api.customAgents()` lists them, and `api.deleteAgent(name)` removes one after your yes. A saved agent works at once with `api.spawnAgent({task, agent})`.

[`examples/.jharness/agents/reviewer/`](../examples/.jharness/agents/reviewer) reviews the uncommitted changes and can't change anything. Copy it into `.jharness/agents/` and run `jharness --agent reviewer`.

<!-- file: examples/.jharness/agents/reviewer/agent.json -->
```json
{
  "description": "Reviews the uncommitted changes and reports problems; never changes anything.",
  "tools": ["readFile", "listFiles", "grep", "git"],
  "plan": true,
  "maxSteps": 30
}
```

<!-- file: examples/.jharness/agents/reviewer/helpers.js -->
```js
// Helpers for the reviewer agent. JHarness defines them before every block.

/** Paths with uncommitted changes, staged or not, from `git status --porcelain`. */
function changedFiles() {
  const out = JSON.parse(api.git({op: "status"})).output;
  return out.split("\n")
    .filter(l => l.length > 3 && !l.startsWith("##"))
    .map(l => l.slice(3).split(" -> ").pop());
}

/** The diff of one path against HEAD, staged and unstaged together. */
function diffOf(path) {
  return JSON.parse(api.git({op: "diff", rev: "HEAD", paths: [path]})).output;
}
```

`prompt.md` tells it to call `changedFiles()` and `diffOf(path)`, read around the diff, and report findings with file and line, most serious first.

## Slash commands

A command is a file named after the command, and you type it as `/c-NAME`: `review.md` is `/c-review`. The prefix keeps your commands apart from the built-in ones, so any name works. `/extensions commands` lists them, `/c-` and Tab completes them, and `jharness -p "/c-NAME args"` runs one headless.

The agent can write commands for you: ask it, and it calls `api.saveCommand({name, text, kind, scope})`. You always see [the whole change](#the-question-before-a-save) and answer yes or no; no mode or saved rule skips the question. It saves to the project's `.jharness/commands/` (only in a trusted project) or, with `scope: "user"`, to `~/.jharness/commands/`. `api.commands()` lists them (`{commands, errors}`, the errors being files that didn't load) and `api.deleteCommand(name)` removes one, after your yes; without a `scope` it finds the command in the project or your folder. Hooks, tool definitions and settings stay out of the agent's reach.

- **`NAME.md`** is a prompt. `$ARGUMENTS` becomes what you type after `/NAME`. Front matter may give a `description` and `args: a, b, c`, the choices Tab offers.
- **`NAME.js`** defines `run(args)`. It may call the `api` first and returns a prompt string, `{prompt}`, `{print: text}` (shown, not sent) or nothing. A first-line `//` comment describes it, as for [functions](#functions); `const description = "…"` does too and wins when both are there. `const args = [...]` works like the front matter.

<!-- file: examples/.jharness/commands/review.md -->
```markdown
---
description: review the uncommitted changes, optionally only in the given paths
---
Review the uncommitted changes in this project $ARGUMENTS.

Use api.git({op: "diff"}) and api.git({op: "status"}) to see them, and read the changed files where you need more context.
List concrete problems first (bugs, missing tests, risky changes), each with the file and line, then smaller remarks.
Don't change any files.
```

<!-- file: examples/.jharness/commands/changed.js -->
```js
// An example JS slash command (spec 035): /changed prints the changed files without asking the model.
const description = "list the files git sees as changed";

function run(args) {
  const lines = JSON.parse(api.git({op: "status"})).output.split("\n").filter(l => l && !l.startsWith("##"));
  return {print: lines.length ? lines.join("\n") : "No changes."};
}
```

## Functions

Functions are code the agent writes once and reuses. Commands are yours; functions are the agent's. It saves one with `api.saveFunction({name, description, code, scope})` (`api.functions()` lists them as `{functions, errors}`, and `api.deleteFunction(name)` finds one in the project or your folder), and from the next block on, every block of the main agent and of every subagent can call it as `fn.NAME(...)`, in this session and later ones. The system prompt lists them, so the agent knows what it already has. `/extensions functions` lists them for you.

- **A file per function.** `NAME.js`: the first line is a `//` comment that says what it does, the rest declares `function NAME(...)`. Names are a lower-case letter, then letters and digits. At most 16 KB a file and 50 functions; `/extensions functions` lists files that don't load, with the reason. In `~/.jharness/functions/`, a file that others can write, in a folder others can write, or that someone other than you or root owns doesn't load; after `chmod o-w` it loads at the next block.
- **Who decides.** A project function (`.jharness/functions/`, the default, only in a trusted project) is decided like a file write: `accept-edits` and `auto` allow it, `ask` asks you with [the whole code](#the-question-before-a-save). Saved without a question, its diff shows in the main view and the page as that of any file that the agent writes (`/diffs`). A user function (`scope: "user"`, `~/.jharness/functions/`) works in every project, so it always asks, as commands do. Before you're asked, the code runs once with every change refused, to check that it loads.
- **The same sandbox.** A function runs inside the block that calls it, with the same gate, hooks and limits, so it can do nothing the block couldn't. Its file runs the first time a block uses it; one that fails to load throws `fn.NAME failed to load: …` when used, and a name that isn't saved throws `there is no fn.NAME`. A project function hides a user one of the same name.
- **They chain.** The `api` returns JSON strings; functions return plain values, so they chain like a shell pipe. With the three examples in `examples/.jharness/functions/`, `ls | grep TODO | wc -l` over Java files is `fn.matches("TODO", fn.files("*.java")).length`, and `head` is `.slice(0, 10)`.

<!-- file: examples/.jharness/functions/files.js -->
```js
// The workspace's files that match a glob, as an array of paths: fn.files("src/**/*.java").
function files(glob, path) {
  return JSON.parse(api.listFiles({glob: glob, path: path, max: 5000})).files;
}
```

<!-- file: examples/.jharness/functions/matches.js -->
```js
// Lines that match a regular expression, as [{path, line, text}]; paths narrows them: fn.matches("TODO", fn.files("*.java")).
function matches(pattern, paths) {
  const all = JSON.parse(api.grep({pattern: pattern, max: 5000})).matches;
  if (paths === undefined) {
    return all;
  }
  const keep = new Set(paths);
  return all.filter(m => keep.has(m.path));
}
```

## Skills

A skill is a folder of instructions for one kind of task, with optional helpers and files. Only each skill's name and description go into the system prompt; when a task matches, the agent calls `api.skill("NAME")` for the rest. Type `/s-NAME [ARGS]` to ask the agent to use one (Tab completes it); `/extensions skills` lists them, and `jharness -p "/s-NAME args"` works too.

| File | Holds |
| --- | --- |
| `SKILL.md` | Front matter with `description` (required, one line of up to 200 characters, saying when to use it) and `name` (optional; it must be the folder's name), then the instructions. At most 64 KB |
| `helpers.js` | Functions defined before each of the agent's blocks once it has loaded the skill, from its next block on. At most 32 KB |
| Anything else | References and templates the instructions point to; the agent reads them with `api.skill("NAME", {file: "template.md"})` |

- **Your skills are yours.** In `~/.jharness/skills/`, a skill whose `SKILL.md`, `helpers.js` or folder others can write, or that someone other than you or root owns, doesn't load; `/extensions skills` says why, and after `chmod o-w` it loads again.
- **The listing.** The system prompt lists at most 20 skills, by name, each description cut at 120 characters; past that it says how many more there are, and `api.skills()` lists them all. At most 100 skills load; `/extensions skills` lists folders that don't, with the reason.
- **Reading.** `api.skill("NAME")` returns `{name, scope, description, path, body, files, helpers}`; `files` are the paths inside the folder. A file is read only from inside the skill's folder: no `..`, no hidden names, no links, nothing on the deny list, by its path in the skill's folder or in the workspace (such a file isn't in `files` either), and up to 1 MB of UTF-8 text, as `api.readFile`; the result is cut at `timeouts.outputChars` like any other. Each load is a `skill.loaded` event, and each call goes through the gate and hooks as a read.
- **Only instructions.** A skill approves nothing. Its text tells the model what to do, and every call that follows is decided as usual; its helpers run in the block's own sandbox. A project skill hides a user one of the same name.
- **The agent writes them.** `api.saveSkill({name, description, body, helpers, scope})` writes `SKILL.md` and `helpers.js` in the project (only a trusted one) or, with `scope: "user"`, in `~/.jharness/skills/`. A field it leaves out is removed; other files in the folder stay. You always see [the whole change](#the-question-before-a-save) and answer yes or no; no mode or saved rule skips the question. `skill.changed` records each save.

[`examples/.jharness/skills/release-notes/`](../examples/.jharness/skills/release-notes) writes release notes from the commits since a tag:

<!-- file: examples/.jharness/skills/release-notes/SKILL.md -->
```markdown
---
name: release-notes
description: write release notes for the commits since a tag or ref, in the project's changelog style
---
Write release notes for the changes since the ref the user names (a tag such as v1.2.0; default: the last 30 commits).

1. Call `commitsSince(ref)` (defined from your next block on) to get the commits as `{hash, subject}`.
2. Read `CHANGELOG.md` if the project has one, and follow its headings and tone.
3. Group the commits with the headings in `template.md` (read it with `api.skill("release-notes", {file: "template.md"})`). Leave out merges, version bumps and changes nobody using the project would notice.
4. Write one line per change, in the imperative, saying what a user gets, not how it was done.
5. Show the notes in your reply. Don't write them into a file unless the user asks.
```

<!-- file: examples/.jharness/skills/release-notes/helpers.js -->
```js
// Helpers for the release-notes skill. JHarness defines them before every block after api.skill("release-notes").

/** The commits after `ref` (or the last 30 without one), newest first, as [{hash, subject}]. */
function commitsSince(ref) {
  const q = ref ? {op: "log", oneline: true, rev: ref + "..HEAD", max: 500} : {op: "log", oneline: true, max: 30};
  return JSON.parse(api.git(q)).output.split("\n")
    .filter(l => l.trim())
    .map(l => ({hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1)}));
}
```

`template.md` holds the headings the notes use.

## Hooks

A hook file defines any of three functions. Hooks run for every agent, main and subagents, each call in a fresh sandbox; their own `api` calls never run hooks.

| Function | Runs | Gets | May return |
| --- | --- | --- | --- |
| `preTool(call)` | Before each `api` call | `agent`, `api`, `kind`, `summary`, `detail` (the call's arguments) | `{block: "reason"}` to refuse the call |
| `postTool(call)` | After each `api` call | `agent`, `api`, `kind`, `summary`, `status`, and `result` (up to 10,000 characters; none for `api.oldResult`, whose text is the agent's alone) or `error` | `{message: "text"}` to tell the agent something: it reads it with the step's result, under `Hook notes:` as `[hook] text` (at most 2,000 characters a message, 8,000 a step); or nothing |
| `stop(turn)` | When an agent would finish | `agent`, `turn`, `steps`, `continued`, `reply`, `calls` (`api`, `kind`, `summary`, `status`) | `{continue: "message"}` to make it go on, at most 3 times a turn |

For an `api.code` edit, `detail.path` is the file when the edit changes one; otherwise `detail.paths` lists every file, and `detail.moves` each renamed file as `{from, to}`. A pre-tool hook that throws or hits a limit blocks the call. To run lint, a type check or the tests after edits and before the agent finishes, without a hook, use [checks](user-guide.md#checks): JHarness runs those calls itself and hands their failures to the agent. Hooks see the checks' calls too. `/extensions hooks` lists the hooks; `/hook-from-rule` drafts one from a rule in your instruction files ([below](#hooks-from-rules)). Copy the example to `~/.jharness/hooks/` or a project's `.jharness/hooks/`:

<!-- file: examples/.jharness/hooks/guard.js -->
```js
// An example hook (spec 034). Copy it to ~/.jharness/hooks/ (yours) or a project's .jharness/hooks/.
// A hook file defines any of preTool(call), postTool(call) and stop(turn). It runs in its own sandbox
// before or after every api call of every agent; it can block a call, never approve one, and tell the agent things.

// Before a call: return {block: "reason"} to refuse it. call has agent, api, kind, summary and detail.
function preTool(call) {
  if (call.api === "git" && call.detail.op === "push" && /^(main|master)$/.test(call.detail.ref || "")) {
    return {block: "pushing to " + call.detail.ref + " is not allowed; push a branch and open a pull request"};
  }
  const path = call.detail.path || "";
  if ((call.api === "writeFile" || call.api === "editFile") && /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|gradle\.lockfile)$/.test(path)) {
    return {block: path + " is written by the build tool; change the dependency and run the tool instead"};
  }
  return null;
}

// After a call: return {message: "..."} to tell the agent something with its step's result.
// call has agent, api, kind, summary and status, and result or error.
function postTool(call) {
  if ((call.api === "writeFile" || call.api === "editFile") && call.status === "ok" && /^(write|edit) (\S*\/)?package\.json\b/.test(call.summary)) {
    return {message: "package.json was edited by hand; add and remove packages with api.tool(\"npm\", {op: \"add\", package}) so the lockfile follows"};
  }
  return null;
}

// When an agent would finish: return {continue: "message"} to make it go on (at most 3 times a turn).
// turn has agent, turn, steps, continued, reply and calls ([{api, kind, summary, status}]).
// With checks.beforeDone in the settings, JHarness runs the tests itself (user guide: Checks).
function stop(turn) {
  const changed = turn.calls.some(c => (c.api === "writeFile" || c.api === "editFile") && c.status === "ok");
  const tested = turn.calls.some(c => c.api === "tool" && / test\b/.test(c.summary));
  if (changed && !tested && turn.continued === 0 && turn.agent === "main") {
    return {continue: "You changed files but didn't run the tests. Run them (api.tools() shows which tool can), or say why you can't."};
  }
  return null;
}
```

### Hooks from rules

`/hook-from-rule` turns a rule written in an instruction file into a hook, so the host enforces it instead of the model remembering it.

1. `/hook-from-rule` lists the rules of the instruction files in the prompt and `~/.jharness/JHARNESS.md`, numbered with their file: list items and sentences with never, always, must, don't or do not, or that start with only, avoid or no.
2. `/hook-from-rule N` picks one; `/hook-from-rule TEXT` takes any rule. Add `--project` to save it in the project's `.jharness/hooks/` (a trusted project only); otherwise it goes to `~/.jharness/hooks/`.
3. The model drafts it in one normal turn: the file in a block marked `hook` and a `json` block with calls the hook must block and calls it must allow. A rule a program can't check (style, taste) gets a plain answer and nothing more.
4. JHarness runs the hook's `preTool` against each call in a hook sandbox, with every `api` call of the hook refused, and shows the results and the path:

   ```
   Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox.
     ✓ should block: writeFile {"path":"package-lock.json"} — blocked: package-lock.json is written by npm
     ✓ should allow: writeFile {"path":"package.json"} — allowed
   It would be saved to ~/.jharness/hooks/no-lock-edits.js (your hooks, for every project); it loads at the next start.
   ```

5. Only when every case passes, it asks, showing the whole file: `Allow saveHook: save hook no-lock-edits to ~/.jharness/hooks/no-lock-edits.js? [y] yes  [n] no`. A no writes nothing. A yes creates the file (never over another; a name taken gets `-2`). Hooks load only at start, so restart JHarness to use it.

| Rule | Behaviour |
| --- | --- |
| During a turn | Not while another main turn runs; the drafting turn runs like any other, so the prompt stays live and messages wait for it |
| A failing case | The hook isn't offered; run the command again for a new draft |
| A hook that throws or runs too long | That case fails; after a sandbox limit the rest are skipped |
| Untrusted project | `--project` is refused before the model is asked |
| Events | `hook.proposed`, `hook.tested`, then `hook.saved` or `hook.declined` (`by`: `user`, `model`, `reply`, `tests`, `trust`, `error`); the browser view shows each as a step line |

## The question before a save

What the agent saves of these kinds is used later, perhaps often, after one yes. So the questions of `saveAgent`, `saveCommand`, `saveSkill`, `saveFunction` and `savePlugin` have the same rules:

- **Everything shows,** as a diff of each file with its unchanged lines and those that go. More than three blank lines in a row show as one (`[… 40 blank lines added …]`), and characters that nobody sees are written out (`\u{200b}`); an emoji's own are not.
- **The last line** says how many lines come and go and what it is used for, such as `save /c-lint (.jharness/commands/lint.js), +12 and -0 lines, whose code runs when you type /c-lint`. What code calls isn't said, as nobody can know it from its text: read the code. When a project's one takes the place of one of your own, it says so.
- **Too long** is refused: more than 1,500 rows at 40 columns. (A project's function that is saved without a question has no such limit.) When only the old and the new text together are longer, the new one shows whole and a sentence says that the lines that go don't, and which files go as a whole. A plugin that is there is then yours to change.
- **After your yes** what you saw is written, all files or none. When one changed while you read, nothing is.
- **Your own in `~/.jharness`:** the agent can't read the files of your commands, agents and plugins. A refusal and the events that plugins get name only what was to be saved and where.
- **A delete** shows what goes in the same way; of a long text the first rows, and how many lines more go; of an agent also the name of each file.

A hook finds the diff in `call.detail.diff` and, but for plugins, the plain text in `call.detail.text`: of an agent or a skill all files one after the other, each under its name. When the save or delete is in your `~/.jharness`, a project's hook gets no diff and a shorter `summary`, and for a delete an empty `text`, so that it can't read what you have there; your own hooks get all.

## Plugins

A plugin is a folder with `plugin.json` and `plugin.js`. Each of its runs is a locked process of its own, on the events it names; the agent never waits for it. It shows a line and rows, and offers actions you pick. It never talks to the agent: an action with `send` only fills your input. (One exception: when the agent saves a plugin of the project, it reads what `init` failed with.)

| `plugin.json` field | What it is |
| --- | --- |
| `description` | One line, shown in `/plugins` and the trust question |
| `events` | Event types it gets: exact (`turn.completed`), a prefix (`file.*`) or `*`. Model text chunks and other plugins' events never come |
| `tools` | The `api` methods its code may call (`readFile`, `git`, `tool:maven`). None by default. `spawnAgent`, `messageAgent`, `stopAgent` and `savePlugin` are refused |

| Function in `plugin.js` | Runs | Returns |
| --- | --- | --- |
| `init(ctx)` | Once, at start and when turned back on; `ctx` has `name` and `scope` | A result |
| `onEvents(events, state)` | After events it named, at most once per `plugins.minInterval` (500 ms), with up to 200 of them | A result |
| `onAction(id, state)` | When you pick an action without `send` | A result |

A result is `{state, display: {line, badge, rows}, emit, actions}`, each optional:

| Key | Limits |
| --- | --- |
| `state` | Any JSON, up to 64 KB; given back on the next run |
| `display.line` | Up to 200 characters; the row under the input, `NAME · line` |
| `display.rows` | Up to 20 strings or `{text, tone}`, 300 characters each; tones `normal`, `dim`, `accent`, `ok`, `warn`, `error` |
| `emit` | Up to 10 events of type `plugin.NAME.*`; the host stamps them as the plugin's |
| `actions` | Up to 5 `{id, label, send?}`; `send` (up to 4,000 characters) fills your input when picked |

Plugins load at start; one added or changed later loads with `/plugins reload`. Its `api` calls follow your permission mode, as the agent's do. Plan mode refuses them all. A question it asks waits like a background subagent's (`/answer plugin-NAME`), takes only yes or no, and is refused after `agent.backgroundQuestionWait`. Hooks see it as agent `plugin-NAME`. Limits under `plugins` in settings cap its calls and events; 3 failed runs in a row turn it off. `--no-plugins` loads none, and `-p` never does.

- **The agent writes and repairs them.** `api.savePlugin({name, manifest, code, scope})` writes `plugin.json` and `plugin.js` of one plugin in the project or, with `scope: "user"`, in `~/.jharness/plugins/`. For a fix it gives one of the two, or `oldText` and `newText` for one place in a project plugin's code; the rest stays.
  - **The question** comes in every mode, takes yes or no, and no saved rule answers it. It shows every line and every character that changes in both files, and the code whole, and its last line says how much it is and names the rights that the plugin gains: `replace the plugin activity (.jharness/plugins/activity/), +4 and -1 lines, which may then also call writeFile`. Read that line: the code runs at each event it names, in your session's mode. Characters that nobody sees, such as a zero-width space, are written out (`\u{200b}`), and more than three blank lines in a row show as one (`[… 40 blank lines added …]`).
  - **When the files on the disk aren't those that run**, as after a `git switch`, it shows both files whole and names all rights, since your yes starts them all. When `plugin.js` changes it always shows every line of it, as a small change can alter what lines further down do.
  - **After your yes** what you saw is written, both files or none, and only this plugin starts again. One that you turned off stays off. The agent reads whether it runs, and what `init` failed with; later errors, and all errors of your own plugins in `~/.jharness`, are for you only.
  - **Refused:** in plan mode, in a project you don't trust (your own plugins too), in `-p`, through a link, for a name on the deny list, by another plugin, a plugin that wouldn't load, one with more `api` methods than the agent has itself or with methods or events that don't exist, and a change of more than 1,500 rows at 40 columns. Of a save of your own plugins it reads only that it wasn't saved; a notice tells you why. `/undo` doesn't bring the old version back. `plugins.saved` records each save.
- **Where to call `api`.** Call it from `init`, `onEvents` or `onAction`. JHarness first runs `plugin.js` once to see which functions it defines, and refuses every `api` call in that run.
- **Network.** A connection a plugin opens with `api.http`, `api.fetch` or a process it starts (`api.git`, `api.tool`) that no rule allows asks as `connect HOST:PORT (for plugin-NAME)`, held like its other questions, yes or no only. A refusal counts toward the 3.
- **Saving code.** `saveFunction` and `saveCommand` load the code once to check it before asking. That happens only when `tools` lists the method and plan mode is off, and the code's own `api` calls then go through the plugin's tools, not the session's.
- **`saveAgent`.** An agent a plugin saves isn't held to the plugin's `tools`: it gets the tools its file names. The question still shows the whole file and takes yes or no, so read it before you allow it.

| Where | What you do |
| --- | --- |
| Terminal | Rows under the input; `/plugins` lists them, `/plugins NAME` shows one, `/plugins NAME ACTION` picks, `/plugins off\|on NAME`, `/plugins reload` reads the folders again ([Changing extensions while running](#changing-extensions-while-running)) |
| Browser | The control link's Plugins pane, at the right: rows, actions, questions, off and on, and Reload plugins. The watch link shows the rows only |

Copy the example to `~/.jharness/plugins/changes/` or a project's `.jharness/plugins/changes/`:

<!-- file: examples/.jharness/plugins/changes/plugin.json -->
```json
{
  "description": "Shows the branch and the files changed in this session, and offers to review them",
  "events": ["file.changed"],
  "tools": ["git"]
}
```

<!-- file: examples/.jharness/plugins/changes/plugin.js -->
```js
// An example plugin (spec 128): copy the folder to ~/.jharness/plugins/ or a project's .jharness/plugins/.
// Each function returns a result; every field is optional:
//   state   - any JSON, given back on the next run
//   display - {line, badge, rows}: the row under the input, and the browser pane's section
//   emit    - events of type plugin.changes.*, stamped by the host
//   actions - picked by the user; "send" only fills the user's input, nothing reaches the agent

// One api call, listed under "tools": it goes through the permission gate like the agent's.
function branch() {
  try {
    const r = JSON.parse(api.git({op: "status"}));
    if (r.exitCode !== 0) return "no git";
    // Porcelain status: "## main...origin/main [ahead 1]", "## No commits yet on main", "## HEAD (no branch)".
    const m = /^## (?:No commits yet on )?(\S+?)(?:\.\.\.|\s|$)/m.exec(r.output);
    return !m || m[1] === "HEAD" ? "detached" : m[1];
  } catch (e) {
    return "no git"; // refused, or plan mode
  }
}

function show(s) {
  const n = s.changed.length;
  return {state: s,
    display: {line: s.branch + " · " + n + (n === 1 ? " file" : " files") + " changed", badge: n ? String(n) : "",
      rows: s.changed.slice(-20).map(p => ({text: p, tone: "accent"}))},
    actions: [{id: "review", label: "Review changes", send: "Review the changed files: " + s.changed.join(", ")},
      {id: "refresh", label: "Refresh"}]};
}

// init(ctx): at start and when turned back on; ctx has name and scope.
function init(ctx) { return show({changed: [], branch: branch()}); }

// onEvents(events, state): the events plugin.json names, since the last run, oldest first.
function onEvents(events, s) {
  for (const e of events) if (e.type === "file.changed" && !s.changed.includes(e.path)) s.changed.push(e.path);
  return Object.assign(show(s), {emit: [{type: "plugin.changes.count", files: s.changed.length}]});
}

// onAction(id, state): the user picked an action without "send".
function onAction(id, s) {
  if (id === "refresh") s.branch = branch();
  return show(s);
}
```

## Tool definitions

A tool definition, `NAME.json`, lets the agent run one program with typed options: `api.tool("NAME", {op, ...fields})`. Nothing from the request reaches the command line except checked field values, each in a fixed place, and the approval question shows them. The shipped Maven, Gradle, npm, pnpm, Yarn, Go, gofmt, uv, pip, pytest and Cargo definitions are in [`examples/.jharness/tools/`](../examples/.jharness/tools). `jharness tools check` validates your files. Every shipped definition but gofmt declares `folder`, so each app of a monorepo builds in its own folder; gofmt keeps its `folder` field, the folder to check, since it always runs in the root.

The smallest one:

<!-- file: examples/.jharness/tools/gofmt.json -->
```json
{
  "description": "gofmt as a check: lists the Go files whose formatting differs. It changes nothing.",
  "executable": "gofmt",
  "proxy": "none",
  "operations": {
    "check":        { "args": ["-l", "."] },
    "check-folder": { "args": ["-l", "{folder}"] }
  },
  "fields": {
    "folder": {
      "type": "folder",
      "required": true,
      "args": ["{}"],
      "description": "A folder in the workspace to check"
    }
  }
}
```

Top-level keys:

| Key | Holds |
| --- | --- |
| `description` | One line the agent sees in `api.tools()` |
| `executable` | A program on `PATH`. Shells and command runners (`sh`, `bash`, `env`, `sudo`, `xargs`, `timeout`, `make`, `gmake` and others) are refused; make runs each recipe through `/bin/sh` |
| `wrapper` | `{"file": "mvnw", "checksum": "path/to/properties"}`: a project file used instead when present, in the project root or up to three folders below it (`.venv/bin/pytest`). Your files only |
| `proxy` | How it reaches the egress proxy: `env` (`HTTP_PROXY` and friends), `java-options`, `maven-settings` (adds `{proxySettings}`), `npm`, `yarn` (the npm variables and `YARN_HTTP_PROXY`, `YARN_HTTPS_PROXY`), `pnpm` (the npm variables, `pnpm_config_proxy` and `pnpm_config_https_proxy`, and `XDG_RUNTIME_DIR`, an owner-only `locks` folder in the first `writable` folder), or `none` (no network) |
| `javaHome` | true passes the `JAVA_HOME` JHarness was started with, its `bin` first on `PATH` |
| `env` | Variables to set. `~/` at the start means your home. Loader, shell, path, proxy and `BUN_`, `GIT_` and `SSH_` variables are refused |
| `writable` | Home folders it may write besides the workspace, such as `~/.npm`. Your files only; `.ssh`, `.config`, `.jharness` and other sensitive folders are refused |
| `loopback` | `"macos"`: allow loopback on macOS (Gradle's daemon). Your files only |
| `reads` | Hidden files this tool reads anyway, read-only (spec 177): `~/PATH` for a credential file the OS sandbox hides, or one inside a hidden folder, such as `"~/.m2/settings.xml"` for a private Maven mirror; or a deny glob of workspace files, such as `".env"` for a test run that needs it. Your files only; never `~/.jharness`; a path in, or around, a folder that the workspace, a tool or a server may write is refused. On Linux it also gives a tool a file of your home that it doesn't see. The user guide lists what is hidden |
| `args` | Fixed arguments before every operation's |
| `offline` | `{"args": [...], "env": {...}}` used in offline mode |
| `folder` | `{"description": "..."}`: every operation also takes a `folder` field, the workspace folder it runs in (default the root), such as `api.tool("go", {op: "vet", folder: "api"})`. The folder must exist inside the workspace (symlinks are followed and checked), and can't be in `.git/` or `.jharness/` or on the deny list. The wrapper is looked up in that folder, then each folder above it up to the root, and its `checksum` path is relative to where it was found; `check: "npm-script"` reads that folder's `package.json`, `check: "pip-requirements"` resolves the file there, `yarn-plugins` checks each `.yarnrc.yml` from there up to the root, and `folder` fields are relative to it. With it, no field may be named `folder`. The sandbox still lets the tool write the whole workspace and its `writable` folders (D-185) |
| `operations` | Op name to `{"args": [...]}`, an argument template where `{field}` takes that field's arguments. One argument may join fields, as `"{package}{version}"` with the version field's `"args": ["@{}"]` gives `zod@^3`, or `zod` with no version; a field inside an argument must have exactly one argument, and the question shows the joined argument. `"serves": PORT` (1024–65535; your files only) makes a background run reachable at `http://localhost:PORT` (D-126). `"serves": "FIELD"` names an integer field instead: its `min`–`max` (within 1024–65535) are the ports allowed, it needs a `default` or `required`, and the operation's args must use `{FIELD}` (D-129). `"userTemp": true` (your files only) lets it also write your temp folder on macOS, as `native-image` needs; Linux gives every build a private `/tmp` anyway (D-134) |
| `fields` | Field name to its type and arguments (below) |
| `conflicts` | Lists of fields that can't be used together, such as `[["tests", "skipTests"]]` |
| `checks` | Host checks of the project before each run: `["yarn-plugins"]` refuses a project whose `.yarnrc.yml` loads Yarn plugins |
| `disabled` | true hides a shipped tool; only `description` may stand beside it |

Field types; each field's `args` gives its arguments, with `{}` for the value:

| Type | Value | Keys |
| --- | --- | --- |
| `flag` | true or false; adds `args` when true | |
| `string` | Must match `pattern` whole; never starts with `-` | `pattern` (required), `check: "npm-script"` (a script in `package.json`) or `check: "pip-requirements"` (a requirements file that only names packages) |
| `enum` | One of `values`, each with its own arguments: `{"short": ["-short"], "full": []}` | `values` |
| `integer` | A whole number | `min`, `max` |
| `folder` | A folder inside the workspace, passed relative to the folder the tool runs in; not in `.git/`, `.jharness/` or on the deny list | |

Every field may also have `required`, `default` and `description`. A pattern may use lookaheads, as the shipped `package` fields do to refuse names ending in `.tgz` (`(?!.*\.(?:tgz|tar|gz|zip)$)…`). Back-references (`\1`), looking back, possessive repeats (`a++`), atomic groups and a few rarer forms aren't taken: the tool doesn't load, and the message names the part.

A project's definitions add or replace yours, once you trust the project. JHarness asks again when one is new or changed, and `-p` leaves unconfirmed ones out.

## MCP servers

MCP servers go in your own `~/.jharness/settings.json`; a project's `mcp` is ignored. From [`examples/settings.json`](../examples/settings.json):

```json
"mcp": {
  "servers": {
    "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."], "writable": ["~/.npm"] },
    "docs": { "url": "https://mcp.example.com/mcp", "tokenSecret": "DOCS_TOKEN" }
  }
}
```

`npx` downloads its server the first time, and a server that starts can't ask you about a host. So allow the registry first, `/network allow registry.npmjs.org`, and then start JHarness again.

- **stdio servers** take `command` (on `PATH`), `args`, `env`, `secretEnv` (variable name to secret name) and `writable` home folders. They run in the OS sandbox, with the network only through the proxy and your rules. A server's `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin`; when its `command` is a script that starts with `#!/usr/bin/env NAME` and NAME lies beside it but not in those folders, as `node` does beside nvm's and Homebrew's `npx`, their folder comes first; a `PATH` in `env` replaces it all.
- **HTTP servers** take `url` and `tokenSecret`, a secret sent as a bearer token. Their endpoint is allowed through the proxy automatically.
- **Both** take `timeout` (default `60s`).
- **Using them.** The agent lists tools with `api.mcp({list: true})` and calls one with `api.mcp({server, tool, input})`, which asks unless you answered "always". `/extensions mcp` lists the servers and their tools.
- **Secrets.** They come from the environment or `~/.jharness/secrets`, never from the settings file.

Language servers (jdtls, typescript-language-server, gopls, pyright, or your own) are set the same way, in `languageServers` in your settings, and run in the same sandbox without network; a trusted project may only turn them on or off. They aren't extensions the agent calls: their diagnostics come with each step that edits a file they check ([user guide](user-guide.md#language-servers)).

## Status line script

`~/.jharness/statusline.js` defines `status(s)` and returns the line. It runs in its own sandbox with no `api`, after the events that change the line and at most every 250 ms.

<!-- file: examples/statusline.js -->
```js
// An example status line script (spec 042). Copy it to ~/.jharness/statusline.js.
// status(s) returns the line; s.line is the default one. It runs in its own sandbox with no api.
function status(s) {
  const parts = [s.model, s.context.percent + "%" + (s.context.estimated ? "~" : "")];
  if (s.plan) {
    parts.push("PLAN");
  }
  if (s.agents.running + s.agents.held > 0) {
    parts.push(s.agents.running + " running" + (s.agents.held ? ", " + s.agents.held + " waiting for you" : ""));
  }
  if (s.costUsd !== null && s.costUsd !== undefined) {
    parts.push("$" + s.costUsd.toFixed(2));
  }
  parts.push(s.busy ? "working" : "turn " + s.turn);
  if (s.branch !== null) {
    parts.push((s.detached ? "detached at " : "on ") + s.branch);
  }
  return parts.join(" | ");
}
```

`s` has:

- `profile`, `provider` and `model`;
- `context`: `tokens`, `window`, `percent`, `estimated`, `compactAt` and `priceTier` (the profile's first price tier's `above`, or null);
- `mode`, `plan`, and `agent`, the agent the prompt talks to (`main` or a subagent's name);
- `agents`: `running`, `held` and `names` of the background subagents, and `waitedFor`, how many subagents the main agent waits for while no turn of its own runs (0 when it won't go on by itself);
- `cache`: `readTokens`, `writeTokens`, `inputTokens` and `readTotal`;
- `costUsd` (or null), `turn`, `busy`, `waiting` (a main-turn request is out with no reply yet), `busySeconds` (since the turn began; 0 when idle) and `workspace`;
- `branch`, the workspace's git branch (the short commit id when HEAD is detached; null outside git), and `detached`;
- `line`, the default line.

If it throws, hits a limit or returns something other than a string, the default line shows and the TUI says why once. A run over 1 second (10 seconds for the first) turns it off for the session.

## Changing extensions while running

Some kinds pick up a change by themselves; the rest load at start, and a reload picks most of them up without a restart. Trust is the same as at the start: an untrusted project's files never load.

| Kind | A change while JHarness runs |
| --- | --- |
| Custom agents | Used at the next `/a-NAME` or `api.spawnAgent`; the session's own `--agent` stays |
| Slash commands | Used at once: the folders are read again when a file changes |
| Functions, skills | Used at once (`fn.NAME`, `api.skill`); the list in the system prompt follows after `/extensions reload` |
| Plugins | `/plugins reload` or `/extensions reload` |
| Tool definitions | `/extensions reload`, once the main agent's turn and the steps of other agents have ended. A project's tools reload only while each is the one you confirmed; a new or changed one waits for the next start's question |
| [Model profiles and their keys](user-guide.md#models-and-keys) | `/extensions reload`, after the protected files, once the main agent's turn and the steps of other agents have ended; the next request uses them. Open subagents keep what they started with |
| MCP servers | `/extensions reload`, once the main agent's turn and the steps of other agents have ended: new servers start, changed ones restart, removed ones stop; the others keep running |
| Instruction files, `~/.jharness/JHARNESS.md` | `/extensions reload`, once the main agent's turn and the steps of other agents have ended; the next request reads only JHarness's own part and the tools of the system prompt from the prompt cache, once |
| Status line script | `/extensions reload` |
| [Protected files](user-guide.md#permissions-and-trust) | `/extensions reload`, before all others, once the main agent's turn and the steps of other agents have ended |
| Hooks | Only at start: restart JHarness. They guard every call, so none appears or goes mid-session |

- **`/plugins reload`.** Reads both plugin folders again. (A plugin that the agent saves with `api.savePlugin` starts by itself after your yes.) A new plugin starts (its `init` runs), a changed one (`plugin.json` or `plugin.js`) starts again with fresh state, and a removed or broken one stops; the others keep running with their state. It prints a line for each: `new plugin changes (project), loaded`. The browser's plugins pane has **Reload plugins** for the same; on the control link it shows even with no plugin loaded (`No plugins loaded. …`), so the first plugin loads from the browser too (spec 179).
- **`/extensions reload`.** Plugins and the status line script reload at once, and changed hooks are named. The lists of protected files, then model profiles and their keys, MCP servers, tool definitions and instruction files reload once the main agent's turn and the steps that other agents run now have ended (`… reload when this turn ends and sub-1 ends its step`); the prompt stays live, and a line says what changed when it's done.
- **Not loaded yet.** `/plugins NAME`, `/plugins`, `/extensions KIND` and `/extensions` say what differs from the files and what picks it up:

  ```
  New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.
  Plugin notes (user) can't load: plugin.json is not JSON: …. Fix it, then /plugins reload.
  Plugin changes (project) isn't loaded: this project isn't trusted.
  Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it.
  ```

- **A plugin added after trust.** In a trusted project it loads at the reload without a new question, and the reload names it. `--no-plugins` and `-p` load none, and say so.
- **Settings.** Only `models`, `instructions` and `mcp` are read again; other settings, `plugins.disabled` among them, take a restart. The reload names the sections that changed.
