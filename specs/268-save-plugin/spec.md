# Spec 268 — api.savePlugin

Status: In progress · Phase: Bun · Created: 2027-01-01

## Summary

The agent finds the fault in a project's plugin and can't save the fix: `.jharness/` is closed to it, and the refusal names no way out. From this spec on `api.savePlugin` writes one plugin after the user's yes. The question shows the full change and says in words which rights the plugin gains; then that plugin alone starts again and the agent reads whether it runs (D-321).

```
Allow savePlugin: replace the plugin activity (.jharness/plugins/activity/), which may then also call writeFile?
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
| The diff | Of both files, every line and every character of the changes. When what runs isn't what is on the disk (not loaded, changed since, another scope), the unchanged lines too: a yes starts them as well |
| The summary | New or replaced, where (the user's own: "for every project"), and the rights that are gained: methods of `api` and events that the running version doesn't have. For one that doesn't run, all it has |
| Characters that nobody sees | Written out: controls, direction marks, zero-width and other invisible ones, as `\u{200b}` |

Refused instead of shown: a line end that editors don't show as one (a lone `\r`, U+2028, U+2029) in the code, since what looks like a comment could go on as code, and NUL; and a change too long for the question to show whole in the terminal and the browser (190,000 characters). The error says how to go on, such as with several smaller changes.

**After the yes.** What was shown is what is written: both files are read again, and when one has changed, or the question would read differently now, nothing is written and the agent is told to ask again. Both files are written or none. Then this one plugin starts as `/plugins reload` would start it; others that changed on the disk wait for the user. One that the user turned off stays off; one that JHarness turned off after failed runs starts.

**What the agent reads:** `{plugin, change, path, state, error?}`.

| `state` | When |
| --- | --- |
| `started` | It runs. `error` has what its first run, `init`, failed with, cut to 500 characters and named as the plugin's own words |
| `starting` | `init` still runs after 5 seconds, such as one that waits for an answer |
| `off` | The user turned it off |
| `not loaded` | `error` says why: plugins are off in this session, `plugins.disabled` names it, or what the loader found |

**Who may call it.** The main agent and subagents; a background one's question waits, as its others. Not plugins: `tools` can't name it. Hooks have none of the save calls. An agent with a list of `tools` can't save a plugin with methods that it lacks itself, as with `saveAgent`.

**Refused without a question:** plan mode; an untrusted project, for both scopes; a run where nobody can answer; a link anywhere on the path; a file or folder that the deny list names; `oldText` for a plugin of the user's own, whose files the agent can't read.

**The refusal that started this.** A file call below `.jharness/plugins/` names `api.savePlugin`, as those for agents, commands, skills and functions name theirs.

**Undo.** As with the other saves, `/undo` doesn't bring the old version back.

**The event.** `plugins.saved` with `name`, `scope` and `change`; then those of a reload, with `by: "savePlugin"`.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A new plugin, whole files of one that is there, one file alone and a replaced text are saved in the project, and but for the last in the user's folder; what is left out stays byte for byte |
| AC-02 | The question comes in every mode, with a saved rule too, takes yes or no only, and has the full diff of both files: over 200 lines and over 2,000 characters a line, in the terminal and the browser, whatever `ui.diffs` is |
| AC-03 | The summary names each method and event that is gained, also when one pattern covered only part of another before, and none when nothing is gained. For a plugin that doesn't run as it is on the disk it names all, and the diff has every line of both files |
| AC-04 | Invisible characters and controls are written out in the question; line ends that aren't seen as such, and a change too long to show, are refused |
| AC-05 | A file that changed while the question waited, in the diff or elsewhere, a scope that moved, and rights that read differently now: nothing is written |
| AC-06 | A request that the loader would refuse is refused before the question, with the loader's reason, and nothing is written |
| AC-07 | After the yes that plugin alone runs in its new version with fresh state, and the agent reads its state and the first error. Turned off by the user it stays off; after failures it starts. Others that changed on the disk aren't loaded |
| AC-08 | Plan mode, an untrusted project, `-p`, links, deny-listed paths and a plugin's own call are refused; an agent can't give a plugin methods that it lacks |
| AC-09 | When the second file can't be put in place, the first has its old text back |
| AC-10 | File calls below `.jharness/plugins/` name `api.savePlugin`; those of the four other kinds name their own |
| AC-11 | `docs/api.md`, `docs/extensions.md`, the user guide, the agent's guide and the threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| A program that is killed between the two renames leaves the new `plugin.js` with the old `plugin.json` | A moment; both were approved or there before, and the old file grants nothing new |
| Errors after the first run don't reach the agent | Nothing else of a plugin reaches an agent without the user's pick (D-167, which D-321 amends for the first run) |
| The agent can't read a plugin of the user's own, so it can only write it whole | `~/.jharness` is hidden (D-248) |
| The question says which methods, not what the code does with them | That is what the diff is for |

## Out of scope

- Deleting plugins, turning them on or off.
- Settings, network rules, hooks and tool definitions: they stay closed to the agent.
