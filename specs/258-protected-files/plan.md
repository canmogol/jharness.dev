# Plan 258 — Protected files that the user can edit

Spec: `spec.md` · Status: Done · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Agent code still reaches files through `api` alone | Yes |
| III, IV | Processes see what the calls see: one list for both. No new process | Yes |
| V, VI | No network, nothing new crosses to the engine | Yes |
| VII | The shipped list protects what it did but for three names of example files. Only the user's own files, which neither the agent nor a repository nor a process can write, open more; JHarness's keys, its log and the home's credentials are fixed. An invalid or doubtful file stops the start | Yes |
| VIII | `files.protected`, by the host, at the start and at each reload | Yes |
| IX | No package. The shipped list is a text that the program embeds | Yes |
| X | Each rule of the spec has a test; the leak suites and the agreement table run with edited files | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The shipped text, its earlier sums | New, `assets/protected-files`, `assets/protected-files-shipped.txt` |
| Reading the lines, the two files, writing and updating the shipped one, what the start tells | New, `src/security/protectedfiles.ts` |
| Order and exceptions | `src/security/denylist.ts`: the list denies as before; only for what it denies, and only when there are exceptions, it then asks whether these open it. So a path that nothing denies costs what it did. Two groups of globs: what no line opens is asked first and once, then what the lines protect; the exceptions together, and each line alone, only after that |
| rg's exclusions without those that an exception may open | `ripgrepGlobs` |
| One list for a session, replaced whole | `Current` (`denylist.ts`): the file policy, both searches, the tools' folder fields and the sandbox's policy hold it and ask for `now` each time; a walk keeps the list it began with |
| Definitions | `src/agent/denieddefinitions.ts`: the user's lists with the lines; which file it was |
| What links hid | `src/security/linkedfiles.ts`: every link that led to a file, so that a reload can drop the entry when none is denied |
| Reload, result line, note for the agent, event, who is told of a refusal | New, `src/agent/protection.ts`; called by `sessionopen.ts` and first in `extensionreload.ts` |

## What could go wrong, or be attacked

| Attack or mistake | Answer |
| --- | --- |
| A repository brings `.jharness/protected-files`, or `!x` in `files.deny` | Never read; `!x` there is a glob for a file named so, as before |
| `.env.example` is a link to `.env`, or becomes one | The real path is asked too, at each call; the walk hides `.env` |
| `!vault/x` with `vault` protected | Each folder is asked first |
| `!.ENV.example` on Linux, `!docs/**` meant for the top and matching `b/docs` | As written only; a reading of its own that is narrower than `reads` |
| A project repeats a shipped glob in `files.deny`, and the exceptions after it no longer count, or the glob counts as the project's and gets fewer steps | Lines and `files.deny` are kept apart, also when they say the same |
| A file edited with a mistake counts less than it says | Every doubt stops the start: an invalid glob, a comment behind a glob, text that isn't UTF-8, a file that others can write |
| The file is swapped by another user | Owner and mode of file and folder, as for tool files |
| A second JHarness, or the user's editor, writes while the start does | Written whole beside it and moved, under the folder's lock, only when there is none or an unedited one |
| A reload during a walk or a call | Calls ask the list once each, a walk keeps the one it began with; what an old walk finds goes on the links' list only if the new list denies the link |
| A definition that a project's exception opens is refused by its path in its folder | Asked with the path in the workspace too |
| A project's slow globs hold the one thread | They are asked once for each question, before the lines; past their steps the answer is denied |
| A name with a `\` is read in one way by calls and in another by the walk | Both readings are asked in one place, for all questions |
| A list of thousands of lines holds up the first search | Each line is compiled once for all lists; at most 1,000 globs a file |

## Measured first (T001, 2026-12-30)

Linux server, 20,000 files in 400 folders, `files.deny` with two globs, medians of 15 to 25 runs in ms, three runs each:

| What | Before | After |
| --- | --- | --- |
| Walk before a process | 64 to 71 | 62 to 74 |
| Search for links | 23 to 30 | 23 to 27 |
| 2,000 file calls' check by name, fastest of 35 in three runs each | 254, 253, 270 | 268, 267, 262 (+3 %) |
| 2,000 results asked about, the same way | 204, 200, 217 | 215, 211, 206 (+2 %) |
| The list alone, 20,000 paths | 47 to 55 | 49 to 55 |
| The list alone, 20,000 entries | 30 to 46 | 31 to 35 |

- Old and new code ran in turns, on a machine with other work at times.
- **A denied path of 2,000 folders** took 215 ms in the first version, which asked every line about each folder, and 1.3 ms before. Now only the lines that name something in the path are asked: 2 to 5 ms, and 45 ms for one that an exception opens.
- **Against 0.0.6** (`compare/security`, `agent`, `process`): of 192,910 and 84,872 answers about lists, paths and definitions none differs from the code before this spec but for the words that a refusal gained; searches (6,164) and tools (186,099) are the same as 0.0.6's.
