# Spec 270 — The questions of the other saves

Status: Done · Phase: Bun · Created: 2027-01-01

## Summary

`saveCommand`, `saveAgent`, `saveSkill` and `saveFunction` ask with the same kind of question as `savePlugin`, and what they save is used later too. Their questions get what spec 268 gave that one: nothing leaves the screen unread, and the last line says how much changes and what the saved thing may do.

```
Allow saveAgent: replace the agent reviewer (.jharness/agents/reviewer/), +3 and -1 lines, which may then also call git, writeFile?
[y] yes  [n] no:
```

| Call | Today | After |
| --- | --- | --- |
| All four | 60,000 blank lines push what stands above them out of the terminal's memory | Blank lines are folded, and the question has at most 1,500 rows at 40 columns |
| All four | The last line has the name and the path | And the lines that come and go, and what it is used for |
| `saveAgent` | An agent with `writeFile` and `git` reads as one without | Model, mode and methods are in the last line; for one that is there, what it gains |
| `saveFunction` in the project | The diff leaves unchanged lines out, and is cut at 200 | Every line of the code shows |
| A replaced file | The new text alone | The lines that go, too |

## Roadmap items

- The questions of `saveCommand`, `saveAgent`, `saveSkill` and `saveFunction` show all that they save and say what it may do, as that of `savePlugin` does (the review of spec 268)

## Design

**One way to show a change** (`src/agent/askedchange.ts`), for the plugins too: a diff of each file with every line, blank lines folded, and written out what nobody sees. Two exceptions to the last, as they are common in prose and hide nothing: the sign that makes a letter an emoji (U+FE0F) once right behind one, and the joiner (U+200D) between two emojis.

**When it is too long.** The old and the new text together can take twice the rows. Then the new text shows whole, as a new file does, and a sentence says that the lines that go aren't shown, and names each file that goes as a whole, with its lines. If the new text alone has more than 1,500 rows at 40 columns, the save is refused; the error gives the number and the limit. A project's function can be saved without a question: there the length is a reason only when someone is to be asked. Measured: of 149 skills, commands and agents that people use, half have at most 252 rows and the longest that JHarness would take has 1,188. The shipped examples have 79 at most.

**The last line.**

| Call | After the lines that come and go |
| --- | --- |
| `saveCommand`, a prompt | `, which goes to the agent as your words when you type /c-NAME` |
| `saveCommand`, a script | `, whose code runs when you type /c-NAME` |
| `saveSkill` | `, which agents follow for a task that it fits`; with helpers `, and whose helpers.js runs in their blocks` |
| `saveFunction` | `, whose code runs in each block that calls fn.NAME` |
| `saveAgent`, new | `, with the model MODEL and in the mode MODE and with up to N steps, whose helpers.js runs in its blocks, and which may call METHODS`; the model, the mode, the steps and the code when it has them; `every method of api` when it has no list |
| `saveAgent`, there already | The same for what is new: another model, another mode, steps that may be more, other code, and the methods that it gains |
| A project's one that takes the place of the user's own | `, in place of your own of that name` |
| One of the user's own | ` for every project` |

What the code of a command, a skill or a function calls isn't said: code can call a method without naming it, so a list would be a promise that nobody keeps. It has no rights of its own; each call is decided like one of the agent's.

An agent's `tool:NAME` has to name a tool that there is, as in a plugin; the other names are checked already.

**JavaScript** (commands in `js`, helpers, functions) with a line end that doesn't look like one, or NUL, is refused, as for plugins.

**What was shown is what is written.** After the yes the request and the files are looked at again. When a file changed, or the question would read differently now, nothing is written. The code isn't run a second time, as it is the same. An agent's and a skill's files are written all or none. Each file keeps its mode, a command's and a function's too, but for others' right to write it, with which it wouldn't load. What is used later is what is on the disk then: no agent's call and no build can change `.jharness`, and a change by the user's own hand is meant to count.

**What the agent reads of the user's own.** It can't read the files of a command or an agent in `~/.jharness`. So a refusal, and the events that plugins get, name the kind, the name and the path, not the number of lines or what is gained. No other answer depends on the old text: whether the question is too long is decided by the new one alone.

**Deleting** (`deleteCommand`, `deleteAgent`, `deleteFunction`) gives nobody rights, but its question can hide what goes in the same way. It shows the lines that go like this too, with their number. It is never refused for its length: its first rows show, up to the limit, and the last one says how many lines more go, `[… 2,508 more lines go …]`. A line that is longer than the room left shows as far as it goes, and a row says how many characters more, `[… 13,228 more characters go …]`. When an agent's files are cut so, a sentence names each that goes as a whole, with its lines. These rows can't be imitated, as each line of a file stands behind its sign.

**Right-to-left text in the browser.** Since spec 268 everything below `.jharness/` stood in the order of its letters, so a Hebrew skill read backwards. Now that holds for program code and, below `.jharness/`, for `.json`. Prose reads as it is written.

**When JHarness asks doesn't change.** A project's function is decided like a write (D-112): `auto` and `accept-edits` save it without a question. But it showed less than a write then, a line at most. Now its diff shows in the main view and on the page as that of a written file, by `/diffs`: `function.changed` has `path` and `diff` for it.

The event is that of the agent that saved it, so it shows where that one's files do, and not again after a question that showed it.

**Hooks.** `detail.text` stays as it was, beside `detail.diff`; no view shows it for a save or a delete. Of the user's own in `~/.jharness` a project's hook gets what it got before: the name, the path, the scope and the new text, and the summary without the number of lines and the rights. It gets no diff, which has the old text; and for a delete, whose text is the old one, an empty text. So it is after the call and at the turn's end. The user's own hooks get all.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | For each of the four calls, in both scopes: blank lines are folded, invisible characters written out, the last line has the number of lines, and nothing of the new text is left out, over 200 lines and over 2,000 characters a line too |
| AC-02 | A new text of more than 1,500 rows at 40 columns is refused before the question; when only both texts together are longer, the new one shows whole with a sentence |
| AC-03 | The last line says what each is used for; for an agent its model, mode and methods, and for one that is there what it gains, counted by what `tool` covers; names of tools that don't exist are refused |
| AC-04 | A project function's question has every line of the code; who decides is as before |
| AC-05 | A file that changed while the question waited, also where the question reads the same, or a question that would read differently: nothing is written; the code runs once |
| AC-06 | An agent's or a skill's files are written all or none, also on a full disk, and keep their mode |
| AC-07 | Nothing that an agent or a plugin reads tells how long a text of the user's own is or what it gains |
| AC-08 | A delete shows what goes, in both views by its diff alone: folded, its first rows when it is long, and how many lines more. It is never refused for its length |
| AC-09 | In the browser prose below `.jharness/` reads as it is written; `.js` and `.json` there stand in the order of their letters |
| AC-12 | A project function that is saved or deleted shows like a written file, by whoever saved it, and once; without a question its length is no reason to refuse; a hook still finds `detail.text` |
| AC-13 | A project's hook gets nothing of what was in the user's own files, nor how long it was or what is gained, before the call, after it and at the turn's end |
| AC-10 | The plugins' questions are as before but for emojis |
| AC-11 | `docs/extensions.md`, the guide and the threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| `auto` and `accept-edits` save a project's function without a question, and a saved rule can answer for it | D-112; the user's to change |
| A joiner in Persian or Indian letters shows as `\u{200c}` or `\u{200d}` | It can hide something there; rare in what is saved |
| The last line doesn't say what code calls | It can't be known |

## Out of scope

- New calls, hooks, tools and settings.
- When JHarness asks.
