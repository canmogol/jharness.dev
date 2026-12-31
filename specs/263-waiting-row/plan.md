# Plan 263 — A row says that the main agent waits for its subagents

Spec: `spec.md` · Status: Done · Created: 2026-12-31

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Only what is shown changes | Yes |
| III, IV | No process, no agent code. A `statusline.js` gets one number more | Yes |
| V, VI | No connection, no new setting | Yes |
| VII | Names and tasks come from the model: escaped in the terminal, set as text in the page | Yes |
| VIII | The row is read from the subagents' events. Whether main goes on by itself is the terminal's own state, as before | Yes |
| IX | No package | Yes |
| X | No security rule changes; escaping has tests | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Which subagents work, since when, at which step; what main waits for; the row's text | New, `src/cli/mainwaits.ts` |
| Whether main goes on by itself | `src/cli/tui.ts`: `mainNow`, from `busy`, `talking` and the count of automatic turns |
| Drawing it: second by second, order, small windows, questions | `src/cli/screen.ts` |
| The status line's words, `waitedFor` | `src/cli/statusstate.ts` |
| The page's state: `waits` with the subagents' names, times, steps, tasks | `src/cli/browsercontrol.ts` |
| The page's row, header and filter | `assets/web/app.js`, `index.html`, `app.css` |
| `/agents active\|done\|failed` | `src/cli/commands.ts`, `completion.ts`, `helptext.ts` |

The page writes its own row, as it is cut by the page's width and counts on between polls. A test gives both the same subagents and compares the words.

## What could go wrong

| Case | Answer |
| --- | --- |
| The row comes and goes between two turns in a row, and the prompt jumps | `busy` holds over the whole chain of turns, so main isn't idle in between |
| A script in `statusline.js` runs each second while main waits | The row's seconds are drawn without asking for the status line |
| The row stays after the last subagent's end | It is taken away with the event, before the next line prints |
| A task with an escape sequence, a line end, wide or joined characters | Escaped, one line, measured in columns |
| A user-started subagent makes it look as if main waits | It has words of its own, and isn't named beside main's |
| A subagent that the user talks to counts as work for main | Such a turn has no `subagent.started`, so it never does |
| Two subagents named `jack` | Both go by `sub-N` |
| The chosen group of the filter gets empty | Its button stays with 0; nothing jumps back to all |
| A question is hidden by the filter | One that waits for an answer always shows |
| A stored choice is no choice | It counts as all |

## Measured and tried

- 31 faults planted by hand. 27 were noticed at once; three more after a test was added (the row gone before what follows prints, and as soon as main works; the status line during a foreground subagent). The last was a redraw that changed nothing and went.
- After the review 9 more in the parts it named, each noticed by a unit test, and 3 in the page, each noticed by `viewer-check.mjs` in Chromium. A test whose clock stands still found that `/follow` changed the row only with the next second; it changes at once now.
- By hand in tmux at 80x24, 120x40, 50x16 and 80x9, with one and three subagents, one in the foreground, one that asks, one of the user's, in `/follow`, and without Unicode. The seconds agree with the wall clock over 12 seconds.
- `scripts/viewer-check.mjs`, all checks, in Chromium 159, Firefox 159 and WebKit 27.2 on Linux.
