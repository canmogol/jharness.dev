# Plan 269 — The line that main goes on names the subagents that finished

Spec: `spec.md` · Status: Done · Created: 2027-01-01

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Only what is shown changes | Yes |
| III, IV | No process, no agent code | Yes |
| V, VI | No connection, no new setting | Yes |
| VII | Names come from files of the project: escaped in the terminal, set as text in the page | Yes |
| VIII | The line is read from the event of the delivery, no longer printed beside it | Yes |
| IX | No package | Yes |
| X | No security rule changes; escaping has a test | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| `ended` in the event, with the steps of the last run | `src/agent/subagentrunner.ts` |
| Its level, `none` | `src/events/eventlevel.ts` |
| The line's words as pieces with a role | New, `src/cli/finishedline.ts` |
| The names, by the row's rule | `src/cli/mainwaits.ts`, `labels` |
| Printing it; whether the turn started by itself, from `turn.started`; whose end line has printed | `src/cli/eventprinter.ts` |
| The old line goes | `src/cli/tui.ts` |
| The page's line | `assets/web/app.js` |
| A line of its own after a followed reply | `src/cli/tui.ts`, `midLine` |

The page writes its own words, as for spec 263's row; a test gives both the same events and compares them.

## What could go wrong

| Case | Answer |
| --- | --- |
| One ends between the decision to go on and the turn | The line is made from what was handed over |
| The turn doesn't start, or waits behind a `/compact` | No event, so no line until it does |
| A name with an escape sequence or a line end | Escaped; the name's own rule takes control characters out |
| Two `jack`s, one of them still at work | `sub-N` |
| A failed one is hidden behind `and 3 more` | Failed ones come first then |
| A follow-up's steps are added to those of the first task | The steps of the last run, as the row showed them |
| A log written by 0.0.9 has the event at level `all` | The page shows the line at every level |
| The user turns `/follow all` on after one has failed | Only one whose end line has printed goes by its name alone, so the failure is still said here |

## Measured and tried

- 25 faults planted by hand in the words, the names, the event, its printing and the page; each was noticed by a unit test. Those of the page were in its words only: the review planted three in its handlers (who still works, whose turn started by itself), and nothing noticed them. A test now feeds the page and the terminal the same events and compares the lines. With it those three and five more in the handlers are noticed.
- Two faults in how a line under a followed reply begins: one was noticed at once, the other after a test was added.
- By hand in tmux at 100x30, 50x24 and 120x40, with a failed one: a turn that starts by itself, a message with `autoTurns: 0`, `/follow all`, `/events none`, six at once.
- `viewer-check.mjs --only viewer,events,agents` in Chromium 159, Firefox 159 and WebKit 27.2 on Linux.
