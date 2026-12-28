# Plan 246 — The findings of the 0.0.7 release test

Spec: `spec.md` · Status: In progress · Created: 2026-12-27

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I | Unchanged | Yes |
| II | Unchanged; the lock on a folder is taken by the host, in the user's own `.jharness` folder | Yes |
| III | The lock, the limits and the life of the engine's process are the same. It looks at whether the run's result is a rejected promise, with a function of its own realm that agent code never holds | Yes |
| IV, V | No process or connection is added | Yes |
| VI | Unchanged | Yes |
| VII | Trust and "always" answers: only what somebody answered is written, and an answer that was taken back stays so. When the lock can't be had, the change fails and says so. The reviewer asks more often, never less | Yes |
| VIII | No new action. `review.check` tells of the new case, as of the others | Yes |
| IX | No package. `flock` is the call that session logs use already | Yes |
| X | Tests first, with processes that write at the same moment | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Setting the region again | `Display.#hold` in `src/cli/display.ts`, used by `print`, `draw` and `status`; `redrawStatus` at each prompt (`linereader.ts`) |
| A size word with the same size | `LineReader.resized` |
| A terminal that takes rows from the bottom and forgets the region | `Vt.resize` with `bottom`, and `Vt.forget`, in `test/support/vt.ts` |
| Read, change, write under a lock | `changeJson`, `alone` and `aloneNow` in `src/events/privatefile.ts`; `truststore.ts`, `projectrules.ts`, `ruleseditor.ts`, `settings.ts` |
| A test in a folder that is deleted | `isTest` of `src/net/rulechecks.ts`, which `deleteFolder` asks in `src/host/api/files.ts`, with `FILLED` for what builds make; the operation's detail has the test as `tests` |
| The line of an error, a rejected result | `src/engine/worker/worker.ts`, `realm.js` |
| An engine's file that is cut short | `fault` in `src/engine/engine.ts` |
| Notices below the question | `AboveWriter.silence`, called where `TerminalPrompter` stops a question |
| The line that is open | `Tui.midLine`, now kept for its speaker; `eventprinter.ts` ends it before a line |
| A block that streams while nobody follows | `Unseen` in `styler.ts`, kept for each subagent by `eventprinter.ts` |

## What can go wrong

| Case | Answer |
| --- | --- |
| A file system without `flock` | The change is made without the lock, from what the file holds then |
| A program is stopped while it holds the lock | Others wait two seconds, a typed command 0.2, then the change fails and says that another jharness is changing files there |
| The folder of `permissions.json` isn't there yet | It is made first, 0700, as before |
| A terminal that shows each sequence as it comes | The region goes back within one write, before any text |
| The size is read as the new one before the signal came | The region isn't touched; the signal follows |
| A window with fewer rows than the status needs, or of an unknown size | No region is set, as before |
| A `Mach-O` file for several processors | Its parts are not looked at; the start of the engine finds what is wrong |
