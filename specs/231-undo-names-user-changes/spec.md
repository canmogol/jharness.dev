# Spec 231 — Undo names every change of yours

Status: Draft · Phase: After 0.0.4 · Created: 2026-12-24

## Summary

`/undo` and `/rewind` stop and name a file the user changed after the agent wrote it (D-044). Two cases get past that check today, so text the user added can go without a word.

| Case | Now | After |
| --- | --- | --- |
| In one turn the agent creates or edits a file, the user changes it, the agent moves it | `/undo` deletes the moved file with the user's text and reports success | It stops and names the moved file |
| The agent changes a file in two turns, the user changes it in between, `/rewind` goes back over both | The user's text is replaced without a word | It stops and names the file |

## Roadmap items

- `/undo` and `/rewind` name a file the user changed before the agent moved it, or between two turns that both changed it, instead of replacing the user's text

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Undoing the agent's work never takes mine without telling me | US-2.4, D-044 |

## Design

| Piece | What it does |
| --- | --- |
| A move carries the mark | The checkpoint's mark "someone else changed this between two of the agent's changes" goes from the old name to the new one, for `api.moveFile` and for a language server's file rename, along a chain of moves too. Only when the move happened |
| Between turns | When several turns are undone, what each turn found in a file is compared with what the undone turn before it that changed the file left. Another text, a file gone or one that came back is a change by someone else |
| When that is no conflict | The text found is the one the undo goes back to, so nothing is lost; or the file already holds that text though the agent left another, as after an undo that stopped part way or when the user put it back |
| A file moved in a later turn | Its old name is named, as the user's text is in the turns being undone; nothing is written, so the moved file stays too |
| Changed within a turn, then changed or deleted in a later one | The later turn's copy holds the user's text and the undo would drop it: named |
| A file over 10 MB in a later turn | Its text wasn't saved, so it can't be compared: it is named. When the first text was over 10 MB too, the undo writes nothing there and no copy is lost, so it runs and lists the file as not restorable, as before |
| Permission bits | Unchanged: bits someone set between turns stay (spec 227), and are no conflict between turns |
| The message | For a change between turns it adds that undoing one turn at a time (`/undo`) brings that text back |
| Deleted in the same turn | When the agent deleted or replaced a file that the user had changed since the agent created it in that turn, the text is gone before any undo. The undo runs, and says that the change is in no copy |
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
| A formatter or build the agent ran between its edits counts as someone else | The checkpoint sees that the text changed, not who changed it. The file is named; `--force` or one `/undo` at a time goes on |
| A file that existed before the turn, was changed by the agent and then by the user, and was deleted by the agent in the same turn | `/undo` still stops and names it, as before, though the text is gone already |
| After an undo that stopped part way, a file it had put back and the agent then changed again can be named | Safe: nothing is written; `--force` goes on |
| A file moved by the user or a process | Its new name is in no checkpoint, so it stays |

## Out of scope

- Saving a copy of the user's text at each change within a turn.
- Forcing an undo from the browser.

## Dependencies and assumptions

- No new dependency, binary or process type. Builds on specs 007, 180, 203 and 227.
