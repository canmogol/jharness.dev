# Spec 231 — Undo names every change of yours

Status: Done · Phase: After 0.0.4 · Created: 2026-12-24

## Summary

`/undo` and `/rewind` stop and name a file the user changed after the agent wrote it (D-044). Two cases get past that check today, so text the user added can go without a word.

| Case | Now | After |
| --- | --- | --- |
| In one turn the agent creates or edits a file, the user changes it, the agent moves it | `/undo` deletes the moved file with the user's text and reports success | It stops and names the moved file |
| The agent changes a file in two turns, the user changes it in between, `/rewind` goes back over both | The user's text is replaced without a word | It stops and names the file, by its new name if the later turn moved it |

## Roadmap items

- `/undo` and `/rewind` name a file the user changed before the agent moved it, or between two turns that both changed it, instead of replacing the user's text

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Undoing the agent's work never takes mine without telling me | US-2.4, D-044 |

## Design

| Piece | What it does |
| --- | --- |
| Text goes along with a move | Someone else's text in a file is followed to the file's new name, for `api.moveFile` and for a language server's file rename, along chains of moves within a turn and over several. Only for a move that stayed, and only text: changed permission bits don't go along |
| Between turns | When several turns are undone, what each turn found in a file is compared with what the undone turn before it that changed the file left. Another text, a file gone or one that came back is a change by someone else |
| When that is no conflict | The text found is the one the undo goes back to, so nothing is lost; or the file already holds that text though the agent left another, as after an undo that stopped part way or when the user put it back |
| A move that can't remove the old file | It is taken back: the new file goes, no event says it came, and the checkpoint is as before the move. A file someone else puts at the new name meanwhile is never overwritten: the move is refused. When the new file can't be removed either, for a code rename too, the text is in both files, and undo names each one it would change or delete |
| A file moved in a later turn | The file that holds the text now is named whenever the undo would change or delete it, whatever its old name holds. When the agent has deleted that file too, so that only a copy has the text, the last name it had is named |
| Changed within a turn, then changed or deleted in a later one | The later turn's copy may hold the user's text and the undo would drop it: named |
| A saved copy that can't be read | Each turn's states are kept as hashes, so a later turn's copy isn't read: a missing one stops no undo, and what the user changed is still named. A missing copy that must be written back stops the undo before it writes anything, forced or not |
| A file over 10 MB in a later turn | Its text wasn't saved, so it can't be compared: it is named. When the first text was over 10 MB too, the undo writes nothing there and no copy is lost, so it runs and lists the file as not restorable, as before |
| Permission bits | Unchanged: bits someone set between turns stay (spec 227), and are no conflict between turns |
| The message | When a later turn's copy is just the user's text, it adds that undoing one turn at a time (`/undo`) may bring that text back. Not when it is known to stop on the way: a file changed since, or another change by someone else in or between the turns to undo |
| Deleted in the same turn | When the agent deleted or replaced a file that the user had changed since the agent created it in that turn, the text is gone before any undo. The undo runs, and says that the change wasn't saved; a later turn that creates the file again doesn't hold it back |
| `--force`, the browser | Unchanged: `--force` restores and names what it overwrote; the browser never forces |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A file the agent created or edited, the user changed and the agent then moved, once or more, in one turn, by `api.moveFile` or a code rename: `/undo` changes nothing and names the file that holds the text; so does a `/rewind` over later turns |
| AC-02 | A move that failed leaves no mark on the new name, and a move of a file nobody else changed is undone as before |
| AC-03 | A file changed, deleted or created again by someone else between two undone turns that both changed it: `/rewind` changes nothing and names it, also when a later turn moved or deleted it |
| AC-04 | No conflict when the text found is the one the undo goes back to, or when only the permission bits changed; an undo that stopped part way still finishes with the same command |
| AC-05 | One `/undo` at a time over the same turns gives the user's text back |
| AC-06 | `--force` restores and names each file it overwrote |
| AC-07 | A user's change to a file the agent created and then deleted in the same turn is named in the result of `/undo`, which runs |
| AC-08 | The user guide says it, and no longer lists the two cases as unnoticed |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| A formatter or build the agent ran between its edits counts as someone else | The checkpoint sees that the text changed, not who changed it. The file is named. When it ran between two turns, one `/undo` at a time goes on; between two edits of one turn only `--force` does |
| A file that existed before the turn, was changed by the agent and then by the user, and was deleted by the agent in the same turn | `/undo` still stops and names it, as before, though the text is gone already |
| After an undo that stopped part way, a file it had put back and the agent then changed again can be named | Safe: nothing is written; `--force` goes on |
| A forced undo that stopped part way, run again without `--force` | It can refuse over a file that is restored already, so the browser can't finish it. Safe: nothing is written; the same command with `--force` finishes it |
| A copy the agent made itself, such as `writeFile(b, readFile(a))` and then `deleteFile(a)` | It can't be told from a new file: `b` isn't named. The undo says that `a` changed and that the change wasn't saved, or stops and names `a` when a copy has it |
| The user deleted the file, or put its first text back, after a later turn changed it | That counts as undone, so the undo runs, and the later turn's copy of the user's text goes without being named |
| Only the permission bits changed between two of the agent's changes of a file in one turn | `/undo` stops and names the file, as before (spec 227) |
| A file moved by the user or a process | Its new name is in no checkpoint, so it stays |

## Out of scope

- Saving a copy of the user's text at each change within a turn.
- Forcing an undo from the browser.

## Dependencies and assumptions

- No new dependency, binary or process type. Builds on specs 007, 180, 203 and 227.
