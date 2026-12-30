# Plan 260 — `/diffs show|short|hide`

Spec: `spec.md` · Status: Done · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VI | Terminal output, and one optional text field of an event | Yes |
| VII | Approvals don't change; a question always shows its diff | Yes |
| VIII | No new action. `/diffs` changes only what one terminal shows, as `/events` does, which has no event either | Yes |
| IX | No package | Yes |
| X | Escape sequences in names have a test; so does the diff of a question at `hide` | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The setting | `src/config/uisettings.ts`: `DIFFS`, `ui.diffs` |
| What is chosen | `Tui.diffs`, set from the settings as `events` is |
| The line | `src/cli/changeline.ts`, new: from the event's body and the room, plain text |
| When it prints | `file.changed` in `src/cli/eventprinter.ts`, the one place that prints diffs of events |
| `/diffs` | `src/cli/commands.ts`, `completion.ts`, `helptext.ts` |
| Whose question showed what | `src/cli/prompter.ts`: `showed`, `forget`; forgotten at the agent's `api.call`, which ends each call, a refused one too |
| Only the user's | `USER_ONLY` in `src/config/settings.ts` |
| `movedFrom`, `edited` | `src/host/api/files.ts` (`move`), `src/host/api/code.ts` (`writePlan`), `contracts/events/events.schema.json` |

## What could go wrong

| Risk | Answer |
| --- | --- |
| A line of the file looks like a diff's head (`--- /dev/null`, `@@ …`), and the line says something false | Only the first three lines are read as head and hunk; after them only a line's sign counts |
| A path with a line end or an escape sequence | The path comes from the event, not from the diff, and is escaped |
| A question's diff was shown while `hide` was chosen, and a later change of the same file at `show` isn't printed | What the question showed is forgotten when its call ends, at each choice |
| A trusted project sets `hide`, and the user sees no changes in auto mode | A project's `ui.diffs` is ignored |
