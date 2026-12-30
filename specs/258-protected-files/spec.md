# Spec 258 — Protected files that the user can edit

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

The built-in deny list has `.env.*`, so the agent can't write `.env.example`, a file that is meant to be committed, and the user can't change that (D-041: "none can be removed"). From this spec on the list is a file of the user's, `~/.jharness/protected-files`, with exceptions, and a second one for each project (D-318). A repository still can only add protection.

| Case | Now | After |
| --- | --- | --- |
| `.env.example`, `.env.sample`, `.env.template` | Refused | Open: the shipped list has `!.env.example` and so on |
| The user wants `config/local.env.md` open, or `*.pem` | Can't be done | A line with `!` in the file, or the line taken out, then `/extensions reload` |
| For one project only | Can't be done | `~/.jharness/projects/PROJECT/protected-files`, on top of the general file |
| `files.deny`, the user's or a project's | Adds | Adds, whatever the files open |
| `.git/**`, `*.bodies.jsonl`, `~/.jharness`, the home's credential files | Closed | Closed, whatever the files say |

## Roadmap items

- The built-in list of protected files moves to a file that the user can edit, with exceptions and one more file for each project (user, 2026-12-30; D-318, spec 258)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When my project has an `.env.example`, my agent keeps it up to date, and never sees `.env` | User, 2026-12-30 |
| — | When a file of mine is refused, I learn which line of which file does it, and open it without a new start | User, 2026-12-30 |

## Design

**The file.** One glob a line. `#` at the start of a line begins a comment, blank lines count for nothing, and spaces around a line don't count. `!` at the start opens again. `\#` and `\!` stand for a name that begins so. A `#` after a space inside a line is refused: `*.pem # keys` would protect nothing without a word. A file has 1,000 globs at most: each path is matched against all of them.

**What decides.** From the top of the workspace down, each folder of a path and then the path itself is asked:

1. What is fixed or named by `files.deny` is denied. It is asked once, and that is the end.
2. Else the last line that matches it decides, the project's file after the general one.
3. What is denied is denied with everything in it, so an exception opens nothing inside a folder that is denied as a whole, as in `.gitignore`.
4. A name with a `\` in it, as an archive from Windows leaves behind, is denied where any reading of it is: as one name, or as the path it was there.

**How lines are read.** One that protects: as `files.deny`, in any case and spelling (D-255, D-317). One that opens gives something back, so it matches as it is written only, and keeps case on Linux:

| Line | Opens |
| --- | --- |
| `!.env.example` | A file or folder of that name at every level; not what other lines protect in such a folder |
| `!config/.env.dev` | That path from the top of the workspace or a mount |
| `!/.env`, `!./.env` | The entry `.env` at the top and no other: a `/` or `./` at the start says from the top, as in a line that protects and in `.gitignore`. `!/config/x` is `!config/x` |
| `!docs/**` | What is in the top `docs`, unless a line names `docs` itself |
| `!x/` | Nothing, as no path is written so; the user is told |

**The way to open something.** Every text gives the same one, and none tells the user to change a line that protects: `.env/*` in the place of `.env` would open the file `.env`, and that folder further down. A path from the top belongs to one project, so its line goes into that project's file, which every message names; below the line that protects only when that stands there too. In the general file it would count in all projects. In a mounted folder the path counts from the mount's top, and the same line counts in the project and in every mount.

A line such as `secrets/**` or `*` names each entry in a folder too, so `!/secrets` alone opens nothing below it. A refusal by such a line says so and gives the two lines that open one file, `!/secrets` and `!/secrets/a`, and one for each folder between.

| Lines in the project's own file | Open, in that project alone |
| --- | --- |
| `!/py/.env` | That folder; what other lines name in it stays protected |
| `!/py/.env`, `/py/.env/*`, `!/py/.env/cfg` | That part of it alone |

**Which file counts.**

| State | What holds |
| --- | --- |
| No file, or one that JHarness shipped and nobody edited | The list this JHarness ships; the start writes it |
| Edited | The file as it is. It has to be a plain file (a link to one is followed, as for `settings.json`), the user's or root's, that others can't write, with its folder |
| An invalid line, or a file that can't count | The start stops and names file, line and glob. A reload leaves the list in force and says why |

**A reload** (`/extensions reload`) reads both files again, first of all that it reloads. What deny-listed links hid (spec 254) opens when the new list denies none of the links that led to it. The next call waits for a new search for links. Programs that run already keep what they saw when they started (F-19).

**What the user hears**

- After each reload one line: how many patterns from which file, with the project's path also when there is no file yet.
- When a file call is refused, once for each line by what it says, and anew after a reload that changed the list: which line of which file did it, and the way to open the file or the folder. No path is named, so the log tells nothing new.
- At the start, once for each text of the file: which shipped lines an edited file lacks. And, when it applies, that an unedited file was updated.
- At the start once for the same words, and at each reload: which of the exceptions that the user wrote open nothing, and why; also a plain name that stands above the line which protects it.

**What the agent hears.** A refusal as today, and for a file that a line protects also that the user can open it in `~/.jharness/protected-files`. After a reload that changed something, with the next message: that the list changed, not what is on it.

**Events.** `files.protected` at the start and at each reload: which file, how many patterns and exceptions from it, the same for the project's, and why a reload changed nothing. No glob and no name.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Without a file `.env.example`, `.env.sample` and `.env.template` are open and all else that was denied is denied; the start writes the shipped file and doesn't write over another |
| AC-02 | The last matching line decides, the project's file after the general one; a random test compares the answers with a plain model of "What decides" |
| AC-03 | `files.deny` of the user and of a project, trusted or not, `.git/**`, `*.bodies.jsonl`, `~/.jharness` and the home's credential files stay closed whatever the files say; a `protected-files` in the repository counts for nothing |
| AC-04 | An exception matches as written, in its case on Linux, and opens nothing in a folder that is denied as a whole; one that can open nothing is told |
| AC-05 | A link with an open name to a protected file is refused, and one with a protected name hides the file it leads to |
| AC-06 | Calls by name, listings, both searches, git's output, `api.git add`, instruction files, definitions, mentions, builds and language servers give one answer, for an exception, for a line taken out and for a line added; the agreement table and the leak suites run with edited files too |
| AC-07 | An invalid line, a file that others can write or that isn't a plain one stops the start, naming file, line and glob or the reason; an edited file is never taken for the shipped one in silence |
| AC-08 | `/extensions reload` puts both files in force for every asker of AC-06, tells the result in one line and the agent that the list changed; a broken file leaves the old list and says why |
| AC-09 | What a deny-listed link hid opens at a reload only when no link that led to it is denied any more |
| AC-10 | An unedited file is replaced by a newer shipped one, an edited one is left alone and its missing shipped lines are told once for that text |
| AC-11 | `files.protected` comes at the start and at each reload, with counts and paths only |
| AC-12 | A refusal tells the user, never the agent, the file and the line, once for each line |
| AC-13 | The walk and a file call's check are at most 5 % slower than before |
| AC-14 | Guide, extensions guide, threat model, D-318 and Q298 say the above; D-041 is marked |

## What remains

| Limit | Why |
| --- | --- |
| When `~/.jharness/protected-files` is a link into a folder that the agent works in, the agent can change the list for the next start or reload | The same holds for `settings.json`; the guide says to keep both elsewhere |
| A program that runs during a reload that protects more goes on seeing the files | F-19 |
| rg isn't told to leave out what a line protects when a later exception could open some of it; it reads such files, and the host drops their results before anything sees them | rg has no exception that doesn't switch off `.gitignore` too |

## Out of scope

- Editing the files through a command or the browser.
- Exceptions in `files.deny`, or for what is fixed.
