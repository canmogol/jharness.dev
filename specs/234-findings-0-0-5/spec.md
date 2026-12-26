# Spec 234 — Fixes from the 0.0.5 release test

Status: In progress · Phase: After 0.0.5 · Created: 2026-12-26

## Summary

The findings of the 0.0.5 release test that are left (`findings/v0.0.5.md`), and one of 0.0.4's (F-M41).

| Case | Now | After |
| --- | --- | --- |
| A `files.deny` glob that isn't valid | A crash report, exit code 3 | The settings file, the key, the glob and what is wrong with it, exit code 2 |
| Esc during a git `switch`, `pull` or `restore` | "No files changed.", with thousands of files changed | What git left, for the user, the agent and `/diff` |
| Esc while a large `restore` saves its copies | The turn goes on for 16 to 24 s | It ends after the file being saved, and nothing is restored |
| The hint after a build that couldn't read a hidden file, on macOS | It says that such files read as empty | It says that they are refused |
| `moveFile("price.js", "Price.js")` on a disk that ignores case | "from and to are the same file" | The same, and how to do it: two moves, through another name |
| `/undo` of those two moves, on such a disk | It says "Restored", and the file is gone | The old name, text and permission bits are back |
| `install.sh` when `gh` can't start its verifier | The attestation "doesn't verify" | It couldn't be checked, and what to try; nothing is installed, as before |

## Roadmap items

- The 0.0.5 findings
- The 0.0.4 findings: `moveFile` and the letter case (F-M41, F-M05): the error says how

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I stop the agent, I and the agent know what state my files are in | D-207, spec 232 |
| — | When a setting is wrong, I learn which one and where | D-043 |

## Design

| Piece | What it does |
| --- | --- |
| Deny globs | They are compiled when the settings are read, in each form that JHarness also matches (as written and in Unicode NFC). A glob that fails in one refuses the settings; none is left out. The forms made from a valid glob (folded for macOS, without its marks) are always valid |
| Other globs in the settings | `languageServers.NAME.files` crashed the same way, and a NUL character in `files.mounts` too; both are refused with the file and the key now |
| Stopped git calls | After git has ended, the call reads where HEAD is, as a call that runs out of time does, with at most 2 s for each lookup. The text goes into the `api.call` event (`git.left`), from there into the notice and the agent's conversation |
| Git calls that finished before Esc | A `switch`, `pull`, `clone` or `restore` that may have changed files is noted in the `api.call` event (`git.files`). The notice names it instead of "No files changed." |
| `restore` | `/undo` has its files, so they count as the turn's file changes, by number |
| `/diff` | When git may have changed files that `/diff` doesn't show, it says so |
| `turn.completed` | `filesChanged` counts restored files too; `gitMayHaveChangedFiles: true` says that there may be more |
| A stop before git began to change files | No files changed, and the notice says just that |
| Saving copies | Esc is looked for before each file. The copies of an interrupted save are dropped, and git doesn't start |
| After git has ended | Files whose inode, size and times are as they were when they were saved are unchanged and aren't read again. The hashes of the others are taken after Esc only when `/undo` or a later change needs them; a file that changed until then counts as changed by someone else |
| A `pull` that is stopped in its fetch, or after it | Nothing was merged, but the text says that the fetch may have updated the remote's branches |
| A failure after a stop | It never hides the stop: the turn is told as a stopped one, and the failure goes with it |
| Another letter case for a name | On a disk that ignores case `moveFile` still refuses it and changes nothing. When the names differ only in letter case and are one entry, the error adds "to change only the letter case of a name, move the file to another name first, then to the new one"; for a link to the file the words stay |
| The order of `/undo` | Over all undone turns, what goes away is removed first; only then is anything written back. An old name that shares its spelling with one that goes away is always written, though its text seems to be there already |
| What `/undo` removes | Only a file that the disk has under the very name the agent gave it. Under another spelling it may be the user's by now: a conflict |
| Events | No new type; `api.call` gets the optional `git` object |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A `files.deny` glob that isn't valid, in the user's settings or a project's, trusted or not, ends `-p` and the terminal UI, also right after the trust question, with exit code 2 and a message with the file, the key and the glob; there is no crash report |
| AC-02 | Every glob the settings accept builds a deny list, with and without case; no form of one is left out |
| AC-03 | A `languageServers` glob that isn't valid and a mount path with a NUL character are refused the same way |
| AC-04 | Esc during `switch`, `pull` or `restore` says what git left in the notice, in `turn.completed` and in the agent's conversation, in the main agent and in a subagent |
| AC-05 | "No files changed." is said only when neither the agent's file calls nor its git calls may have changed any; a git call that finished before Esc is named |
| AC-06 | `/diff`, in the terminal and the browser, says when git may have changed files it doesn't show |
| AC-07 | Esc while copies are saved ends the turn after the file being saved; nothing is restored, no copy or entry of that call stays, not even when saving fails, and copies from earlier in the turn stay |
| AC-08 | Esc after git has begun a `restore` ends the turn without reading the files again; `/undo` brings back every file git changed, and refuses one that changed after |
| AC-09 | The build hint says that hidden files read as empty on Linux and that they are refused on macOS |
| AC-10 | A move that changes only the letter case of a name on a disk that ignores case is refused, changes nothing and says how to do it; a link to the file or a second name of it is refused with the words of before |
| AC-11 | `install.sh` says that the attestation couldn't be checked when `gh` can't start its verifier or get its trust data, and installs nothing; for any other failure the message stays |
| AC-12 | The user guide says the above. `api.d.ts` stays as it is: it is part of the system prompt, which has a size limit |
| AC-13 | On a disk that ignores case no `/undo` or `/rewind` loses a file whose name got another letter case: by two moves in one turn or in several, by a delete and a new file, in a folder spelled anew, after a `restore` that gave it the spelling of git's index, after a new spelling by the user, and when an undo that stopped part way is run again |

## What remains

| Gap | Why |
| --- | --- |
| Files stay half changed after Esc | As in spec 232: git has no way back from there |
| `moveFile` doesn't change the letter case in one step | It was built and taken out again: `/undo` of it had to follow every further spelling by the user or by git, which cost more risk than the step is worth |
| When the text differs too, or the name has a third spelling, `/undo` on such a disk stops with "these files changed since the agent wrote them" and needs `--force` | The disk shows the new file under the old name, and whose change it is can't be told; nothing is lost without `--force` |
| When the undone turns changed a file under two spellings, which takes a new spelling by the user or by git, `--force` may bring back the text of the later one, and rarely an undo without it does | Older than this spec. The older text stays in the session's folder under `~/.jharness/checkpoints`; undoing one turn at a time avoids it when the changes are in different turns |
| Once a name has another letter case, `api.git` `restore` can't name the file, by its old name or its new one: git gets the name on the disk, which its index doesn't know | It is refused with git's words and changes nothing; `restore` of the folder works |
| Hashes put off by Esc cost their time at the next `/undo` or change | Reading the files is what took the time |
| A git call of a background subagent isn't in the main agent's notice | Esc doesn't stop it |

## Out of scope

- Putting half-changed files back.
- Changing the letter case of a file's or folder's name in one step.

## Dependencies and assumptions

- No new dependency, binary or process type. Builds on specs 171, 186, 227, 232 and 233.
