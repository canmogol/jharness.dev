# Spec 268 — api.savePlugin

Status: Done · Phase: Bun · Created: 2027-01-01

## Summary

The agent finds the fault in a project's plugin and can't save the fix: `.jharness/` is closed to it, and the refusal names no way out. From this spec on `api.savePlugin` writes one plugin after the user's yes. The question shows the full change and says in words which rights the plugin gains; then that plugin alone starts again and the agent reads whether it runs (D-321).

```
Allow savePlugin: replace the plugin activity (.jharness/plugins/activity/), +4 and -1 lines, which may then also call writeFile?
[y] yes  [n] no:
```

## Roadmap items

- `api.savePlugin`: the agent saves a plugin, or the fix of one, after a yes to the full change, and the plugin starts again (user, 2027-01-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My agent repairs a plugin of my project, and I only read the change and say yes | User, 2027-01-01 |
| — | I see at once when a fix also asks for more rights | User, 2027-01-01 |

## Design

**The request.** `{name, manifest?, code?, oldText?, newText?, scope?}`

| Field | What it is |
| --- | --- |
| `manifest` | The whole of `plugin.json`, as an object: `description`, `events`, `tools` |
| `code` | The whole of `plugin.js` |
| `oldText`, `newText` | Instead of `code`: one place of the project's `plugin.js` replaced, as `editFile` does it. `oldText` has to occur once |
| `scope` | `project` (the default) or `user`, as for the other saves |

What is left out stays as it is. A new plugin needs `manifest` and `code`.

**Checked before anyone is asked**, as the loader does it: names, sizes, `plugin.json`, one run of `plugin.js` in which every `api` call is refused, a file that others can write, ten plugins at most, a name that one of the user's own plugins has. The agent reads what is wrong. A request that changes nothing is refused too.

**The question.** A `config` change: asked in every mode, whatever rules are saved, yes or no only.

| Part | What it shows |
| --- | --- |
| The diff | Of both files, every line and every character of the changes. More than three blank lines in a row show as one line, `[… 60,000 blank lines added …]`; it can't be imitated, as each line of a file stands behind its sign |
| Unchanged lines too | When `plugin.js` changes, every line of it, old and new: one semicolon or brace less can turn a text further down into code, and a `return` or a value decides whether lines run. And both files whole when what runs isn't what is on the disk (not loaded, changed since, another scope): a yes starts them as well. A sentence says which of the two it is. A change of `plugin.json` alone shows as a change of that file |
| The summary | New or replaced, where (the user's own: "for every project", and "in place of this project's own plugin of that name"), how many lines come and go, and the rights that are gained: events, at most five by name, then all methods of `api`, right before the question mark. For a plugin that doesn't run, all it has |
| Characters that nobody sees | Written out: controls, direction marks, zero-width and other invisible ones, and what looks like a space or like nothing and is none, as `\u{200b}` |

Methods and events have to exist in a save: methods of `api` and defined tools; types of the host's events, prefixes of them, `*` and `custom.*`. Events of plugins aren't taken: they reach no plugin. Otherwise the agent could write its own words into the summary, such as `no-new-rights`. Loading takes any well-formed name, as before.

Refused instead of shown: a line end that editors don't show as one (a lone `\r`, U+2028, U+2029) in the code, since what looks like a comment could go on as code, and NUL; and a question of more than 1,500 rows at 40 columns. tmux keeps 2,000 lines of what went by unless it is told otherwise: what is above them is gone before anyone could read it. 40 columns are half a window, and 1,500 rows leave room for what comes after. Such a change of a plugin that is there is left to the user, since every line has to show; the error says so.

**How every question shows a change**, edits, commands, agents, functions and skills too:

| Where | What |
| --- | --- |
| Terminal | JHarness breaks long lines itself. Each next row begins with `>` in the column where a line has its sign, so that no row can pass for a line of its own. Tabs are spaces: a terminal draws what follows a tab at its edge over and over in the last column |
| Browser | Lines wrap with their spaces and next rows are set in, in a diff and in the text of a command, an agent or a skill. In program code, by the file's name, and in all that lies below `.jharness/` the letters stand in the order of the text in any script. All other files, such as `.md`, `.json`, `.yaml` and `.html`, read as they are written, each line by itself |
| Both | A line is colored by its place in the diff: in a hunk `+++x.y;` is an added line, not a file's name |

**After the yes.** What was shown is what is written: both files are read again, and when one has changed, or the question would read differently now, nothing is written and the agent is told to ask again. Both files are written or none: the old ones are renamed aside first and back when something fails, which needs no room on the disk, and a file keeps its mode. Then this one plugin starts, with exactly these texts: when the disk has others by then, nothing starts and the version before goes on. Others that changed on the disk wait for the user. One that the user turned off stays off, also when a version in between didn't load; one that JHarness turned off after failed runs starts.

**What the agent reads:** `{plugin, change, path, state, error?}`.

| `state` | When |
| --- | --- |
| `started` | It runs. `error` has what its first run, `init`, failed with, cut to 500 characters and named as the plugin's own words |
| `starting` | `init` still runs after 5 seconds, such as one that waits for an answer |
| `off` | The user turned it off. With `error`: `init` failed, and `plugins.failuresToDisable` turned it off |
| `not loaded` | `error` says why: plugins are off in this session, `plugins.disabled` names it, its files changed right after the write, or what the loader found |

**The user's own plugins.** The agent can't read their files, so nothing it reads tells what is in them. First what it gave is looked at alone, and of that it reads each mistake. From then on every refusal is the same, `not saved; the user was told why`, and a notice tells the user; no plugin hears that notice, and in the events of the question plugins read what the agent does: the plugin's name and folder, in place of the summary. Where nobody would be asked (`-p`, plan mode, a background subagent whose questions aren't held) the save is refused before the files are looked at, so that nobody guesses unseen. An error of `init` goes to the user too, and a refused question names neither the size of the change nor the rights.

**Who may call it.** The main agent and subagents; a background one's question waits, as its others. Not plugins: `tools` can't name it. Hooks have none of the save calls. An agent with a list of `tools` can't save a plugin with methods that it lacks itself, as with `saveAgent`.

**Refused without a question:** plan mode; an untrusted project, for both scopes; a run where nobody can answer (the refusal doesn't advise a saved rule or a mode any more, for this and every other change that always asks); a link anywhere on the path; a file or folder that the deny list names; `oldText` for a plugin of the user's own, whose files the agent can't read.

**The refusal that started this.** A file call below `.jharness/plugins/` names `api.savePlugin`, as those for agents, commands, skills and functions name theirs.

**Undo.** As with the other saves, `/undo` doesn't bring the old version back.

**The event.** `plugins.saved` with `name`, `scope` and `change`; then those of a reload, with `by: "savePlugin"`.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A new plugin, whole files of one that is there, one file alone and a replaced text are saved in the project, and but for the last in the user's folder; what is left out stays byte for byte |
| AC-02 | The question comes in every mode, with a saved rule too, takes yes or no only, and has the full diff of both files: over 200 lines and over 2,000 characters a line, in the terminal and the browser, whatever `ui.diffs` is. The summary has the number of lines, blank lines are folded, and more than 1,500 rows at 40 columns are refused |
| AC-03 | The summary names each method that is gained, last, and up to five events, also when one pattern covered only part of another before, and none when nothing is gained; names that don't exist are refused. For a plugin that doesn't run as it is on the disk it names all, and the diff has every line of both files, and `plugin.js` has whenever it changes |
| AC-04 | Invisible characters and controls are written out in the question; line ends that aren't seen as such, and a change too long to show, are refused |
| AC-05 | A file that changed while the question waited, in the diff or elsewhere, a scope that moved, and rights that read differently now: nothing is written |
| AC-06 | A request that the loader would refuse is refused before the question, with the loader's reason, and nothing is written |
| AC-07 | After the yes that plugin alone runs in its new version with fresh state, and the agent reads its state and the first error. Turned off by the user it stays off; after failures it starts. Others that changed on the disk aren't loaded |
| AC-08 | Plan mode, an untrusted project, `-p`, links, deny-listed paths and a plugin's own call are refused; an agent can't give a plugin methods that it lacks |
| AC-09 | When a file can't be put in place, both have their old text and mode, also on a full disk, and a folder made for them is gone; in between nothing loads |
| AC-10 | File calls below `.jharness/plugins/` name `api.savePlugin`; those of the four other kinds name their own |
| AC-12 | In every question with a change, next rows of a long line are marked, and lines are colored by their place |
| AC-13 | Nothing that the agent reads tells what is in a plugin of the user's own: no error, refusal or number, nor a plugin that heard the notice |
| AC-11 | `docs/api.md`, `docs/extensions.md`, the user guide, the agent's guide and the threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| A program that is killed while it renames leaves a plugin without `plugin.json`, which doesn't load; the old files lie beside it as `.plugin.json-….old` and `.plugin.js-….old` | A moment, and better than a new file with an old one |
| What a changed line does to others is for the reader to see | All lines are there to be read; nothing in the question says which of them matter |
| A plugin whose code takes more than 1,500 rows can't be changed by the agent, only its `plugin.json` | Every line has to show |
| `saveCommand`, `saveAgent`, `saveFunction` and `saveSkill` have marked rows and the browser's order of letters from here, but not the rest: no number of lines, no folded blank lines, no limit of rows, no written-out blanks, and a project function's diff leaves unchanged lines out | A spec of its own follows |
| The next row of a letter that a terminal draws wider than two columns can come unmarked | None is known |
| Errors after the first run don't reach the agent | Nothing else of a plugin reaches an agent without the user's pick (D-167, which D-321 amends for the first run) |
| The agent can't read a plugin of the user's own, so it can only write it whole | `~/.jharness` is hidden (D-248) |
| The question says which methods, not what the code does with them | That is what the diff is for |

## Out of scope

- Deleting plugins, turning them on or off.
- Settings, network rules, hooks and tool definitions: they stay closed to the agent.
