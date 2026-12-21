# Spec 195 — Colors in the slash commands' output

Status: Draft · Phase: After v0.1 · Created: 2026-12-21

## Summary

Replies, steps, diffs and errors are colored from the theme's roles (specs 009, 121, 127), but most slash commands still print plain text. This spec paints the output of `/help`, `/context`, `/model`, `/events`, `/diff`, `/todos`, `/mode`, `/thinking`, `/clear`, `/compact`, `/undo`, `/rewind`, `/stop` and `/close` with the same roles, through `Styler`: no new color, no new setting. A nearly full context shows its count in the warning color, and `/diff` is colored as a turn's diffs are. With color off (`NO_COLOR`, a dumb terminal) every line is the plain text it was before.

## Roadmap items

- Colors in every slash command's output, from the theme's roles: `/help`, `/context` (a nearly full context in the warning color), `/model`, `/events`, `/diff` (as colored as diffs in a turn), `/todos`, `/mode`, `/thinking`, `/clear`, `/compact`, `/undo`, `/rewind`, `/stop` and `/close`; plain text with color off, a test per command (spec 195)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A command's answer reads at a glance: what it is about, the current value, what happened and what didn't | User, roadmap |
| — | I see that my context is nearly full before automatic compaction starts | User, roadmap |

## Design

The roles, as `Styler` paints them (spec 121's theme roles; the default theme uses the terminal's own colors):

| Role | Used for |
| --- | --- |
| heading | Section titles (`Commands:`, `Keys:`, `Your commands:`) and a line's label (`Mode:`, `Context:`, `Instructions:`) |
| code | Names and current values: a `/help` row's command or key, a profile's name, the mode, the event level, `shown`/`hidden` |
| dim | Notes in parentheses, "nothing to do" lines (`Nothing to undo.`, `No file changes in the last turn.`), `Compacting…` |
| step | Something done: `Cleared …`, `Compacted …`, `Undid turn 1. …`, `Stopped …`, `Closed …`, `Model: …`, `Changed …'s todo list` |
| warning | Not done: a usage line after a wrong argument, `… isn't running`, `The mode stays …`, a command that waits for the turn or for subagents, an unknown subagent name; a nearly full context's count |
| error | A failure: an unknown profile, a refused rewind, a subagent that can't be closed, `Not compacted` |
| added, removed | `/diff`, through `Styler.diff`, as `file.changed` in a turn |

| Command | Output |
| --- | --- |
| `/help` | Titles heading; each row's command or key code, the description plain; continuation lines plain |
| `/context` | `Context:` heading; the count plain, warning when nearly full; the compaction note dim; `Instructions:` and `Folder instructions (…):` labels heading |
| `/model` | The current profile's mark and name heading, the others' names code; `prompt cache …` and `bodies logged` dim; `/model NAME`: switched step, queued for the turn's end dim, refused error |
| `/events` | `Events:` heading, the level code, the note dim; usage warning |
| `/diff` | `Styler.diff`; none dim |
| `/todos` | The items as a turn's todo list shows them; numbers dim; a change step; a wrong action or agent warning |
| `/mode`, `/thinking` | Label heading, value code, note dim; `already` dim, `stays` and usage warning, a refusal error |
| `/clear`, `/compact`, `/undo`, `/rewind`, `/stop`, `/close` | Done step, nothing to do dim, not done warning, failure error |

Nearly full: the context's tokens reach D-077's window threshold (`compactAt` of the window less the reply's size, the point where automatic compaction starts for the window), whether compaction is on or off. A price tier's lower threshold (spec 204) is about cost, not a full window, so it doesn't count.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each of the fourteen commands paints its output from the theme's roles as in the design, through `Styler`; no new color constant, theme role or setting. |
| AC-02 | `/context` shows the token count in the warning color when the context is nearly full (D-077's window threshold), and not below it. |
| AC-03 | `/diff` colors additions, removals and hunk headers with `Styler.diff`, the same as a turn's diffs. |
| AC-04 | With color off (`NO_COLOR`, a dumb terminal) every command prints the same text as before, with no color sequence; what is printed is still escaped (spec 022). |
| AC-05 | A test per command checks its colors on a live xterm with a theme whose roles all differ; one test runs every command with `NO_COLOR` and finds no color and the same words. |
| AC-06 | The user guide says which role colors what in a command's output. |

## Out of scope

- Other slash commands (`/usage`, `/extensions`, `/theme`, `/plugins` already color their tables and errors).
- The status line, the waiting line and the browser view.
- `/mode auto`'s question, which JLine draws as the prompt.

## Dependencies and assumptions

- No new dependency.
- Output stays in whole lines above the prompt (spec 055); nothing new reads keys, so the main prompt stays live.
