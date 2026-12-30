# Spec 260 — `/diffs show|short|hide`

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

Each changed file prints its whole diff, at every `/events` level. In auto mode long edits push the replies away, and nothing turns them off. From this spec on the user chooses how much of a change shows.

## Roadmap items

- `/diffs show|short|hide` (user, 2026-12-30)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | With `/events none` I read the replies, and see in one line which file changed, or nothing | User, 2026-12-30 |

## Design

| Choice | When a file changes |
| --- | --- |
| `show` (default) | The full diff, as before |
| `short` | One line |
| `hide` | Nothing |

- **Choosing.** `/diffs WORD` for the session; `"ui": {"diffs": "short"}` in the settings for the start. The command doesn't write the settings file. A project's settings can't choose it, trusted or not: the key is ignored with the usual notice, as a repository could keep from the user what the agent changes in it. `/diffs` alone says what is chosen and what the other words do; another word gets the usage; Tab offers the three. It works during a turn, from the next change on.
- **Independent of `/events`:** each choice holds at each level. `/events all` still prints each event with all its fields, and so a change's diff inside its `file.changed` line.
- **Where:** the main view, and `/follow` of one subagent and of all.

| What happened | The line of `short`, in the step color |
| --- | --- |
| A new file | `▸ created src/app.ts (+12 −0)` |
| A changed one | `▸ edited src/app.ts (+12 −3)` |
| A removed one | `▸ deleted src/app.ts (+0 −12)` |
| A moved one | `▸ moved src/a.ts to src/b.ts`, once. No counts: the event's diff has the whole file as new. `▸ moved a.ts to b.ts, with edits` when a language server's rename changed its text too |
| No text diff (a deleted binary or too large file), or an empty file | The same line without counts |
| Nothing: a file written with the text that it had | No line, as `show` prints nothing |
| A diff that was cut at its 200 lines | An edit says so: `(+150 −40, 340 more diff lines)`. A new or removed file has its full count |
| Of a subagent that is followed | `▸ [sub-1] edited …`, as its other lines |

- The line is cut to the window. A name that is too long loses its start, so that the file's own name and the counts stay.
- **A question about an edit** shows the full diff at every choice. After it, `show` prints nothing twice, as before; `short` still prints its line, which says that it was done.
- **What a question showed** stands for the change that its call makes, by the same agent. Once the answer is no, or the call ends without its change, it is forgotten. Until now the next change of that file printed no diff, though nobody had been asked about it.
- **What isn't a diff stays** at every choice: refusals, failures, deleted folders, what `/diff`, `/undo` and `/rewind` print, and what a language server's edit left out.
- **The event** `file.changed` of a move's new name gets an optional field `movedFrom`, the counterpart of `movedTo`: the terminal can't say "moved" without it. A move that stopped half way, with both files there, doesn't have it, nor does a file whose old name the same edit made again. With it `edited: true` says that the text changed too.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `show` is the default and prints what was printed before |
| AC-02 | `short` prints the table's line for each kind of change, and no diff |
| AC-03 | `hide` prints nothing for a changed file |
| AC-04 | A question shows the full diff at each choice; after it `show` doesn't print it again, also when the choice was another one meanwhile |
| AC-05 | Each choice holds at every `/events` level, in the main view and in `/follow` of one and of all |
| AC-06 | The command, its usage, Tab, `/help` and the setting work as described; a wrong value in the settings is refused with its place |
| AC-07 | The line stays one line, no wider than the window, and what a name holds is escaped |
| AC-08 | `file.changed` of a move that was completed has `movedFrom`, from `api.moveFile` and from `api.code` |
| AC-09 | The guide says all this |
| AC-10 | After a question that was answered with no, or whose call failed, the next change of that file shows its diff at `show`, in the main view and in `/follow` |
| AC-11 | `ui.diffs` in a project's settings is ignored, with the notice |
| AC-12 | A file that was renamed and edited says both |

## Out of scope

- `-p` and the browser view: they print as before. So do `/agents NAME` and `jharness log`, which show events.

## Limits

- A file that isn't UTF-8 text, or is too large to read for a diff, and is then overwritten with text counts as created, as its diff's head says.
- A file without a text diff whose move stops half way gives no line at `short`; the error of the call tells it.
- A language server's edit that moves a file away and back with changes prints it as created, as the event's diff has the whole file as new, before this spec too.
