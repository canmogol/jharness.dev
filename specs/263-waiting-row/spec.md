# Spec 263 — A row says that the main agent waits for its subagents

Status: Done · Phase: Bun · Created: 2026-12-31

## Summary

With subagents in the background the main agent's turn ends, and the status line says only `1 running`, the browser's header `idle`. It looks as if all is over, yet the main agent goes on by itself when one of them is done. From this spec on a live row says what it waits for, and when it won't go on by itself. Long lists of subagents get a filter.

| Case | Now | After |
| --- | --- | --- |
| Main's turn ended, its subagents work | `1 running` | `⧗ main waits for sub-5 · 1m 36s · step 9 · TASK…   /follow sub-5`, and `waiting for 1 subagent` in the status line |
| Main's own turn waits for a subagent in the foreground | `working 16s` | The same row; the status line as before |
| Main won't go on by itself | Nothing says so | The row says it, and what to do |
| 12 subagents in `/agents` or in the browser's menu | One long list | `/agents active`, buttons in the menu |

## Roadmap items

- A live row says that the main agent waits for its subagents, or that it won't go on by itself, in the terminal and the browser; a filter for subagents in both (user, 2026-12-31)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | While subagents work I see that the main agent will go on, with whom it waits and for how long | User, 2026-12-31 |
| — | With many subagents I find those that still work, or that failed | User, 2026-12-31 |

## Design

**What main waits for.** Read from the events, as the status line is:

| Main | Subagents that work | The row |
| --- | --- | --- |
| Its turn runs | One in the foreground | Main waits for it. Those in the background aren't named: main doesn't wait for them |
| Its turn runs | Only in the background | None |
| Idle, goes on by itself | Its own, in the background | Main waits for them |
| Idle after Esc, after `agent.autoTurns` turns in a row, or with `autoTurns: 0` | Its own | Still working; write to main to go on |
| Idle, the prompt talks to another agent (`/switch`) | Its own, but for the one talked to | Still working; `/switch main` to go on |
| Idle | Only ones that the user started (`/a-NAME`) | Still working; the reply shows here |

**The texts.** The time counts from the start or the last follow-up, as the status line writes it. A subagent goes by its custom agent's name, or by `sub-N` when it has none or two have the same; commands name `sub-N`, as in the line of its start.

| | One | Several |
| --- | --- | --- |
| Waits | `⧗ main waits for sub-5 · 1m 36s · step 9 · TASK…   /follow sub-5` | `⧗ main waits for 3 subagents: sub-5 (1m 36s) · sub-6 (12s) · jack (40s)   /agents` |
| Write | `⧗ sub-5 is still working · 1m 36s · write to main to go on` | `⧗ 2 subagents are still working: sub-5 (1m 36s) · sub-6 (12s) · write to main to go on` |
| Switch | `⧗ sub-5 is still working · 1m 36s · /switch main to go on` | The same with several |
| The user's | `⧗ jack is still working · 40s · its reply shows here` | `⧗ 2 subagents are still working: jack (40s) · sub-7 (5s) · their replies show here` |

- **One that waits for the user's answer** goes first and says so: `sub-6 (12s, waits for you)`; alone `⧗ main waits for sub-6 · 12s · it waits for you   /answer sub-6`, or `⧗ sub-6 waits for you · 12s · write to main to go on`. Where no name has room: `⧗ main waits for 3 subagents, 1 waits for you`.
- **Too long for the window:** the task is cut, then left out, then the step, then the command. A list ends in `+2 more`, never before one that waits for the user. What to do stays longest.
- **Where:** under the input with the other live rows, as a row above it would move the prompt each time it comes and goes; under the row of waiting questions and above the status line. In a window with fewer than 10 rows, and while the terminal asks a question, it gives way.
- **When:** from the event on, and drawn anew at most once a second. It goes when the last one is done, before anything else prints. It takes no key.
- While `/follow` shows the one that is named, the row leaves the command out.
- Without Unicode: `*`, ` - ` and `.` for `⧗`, ` · ` and `…`, as in the waiting line.
- **A dumb terminal** gets one printed line when main begins to wait after a turn, without a time. A foreground subagent's start is a line there already.

**The status line.** `waiting for 2 subagents` stands for those that main waits for while it is idle; others stay `1 running`, and questions `1 held`. `statusline.js` gets a new `agents.waitedFor`; `running`, `held` and `names` keep their meaning.

**The browser**, with the control link: the row above the message box, cut by the page to its width, and `Show` in place of `/follow`. The header says `waiting for 1 subagent` where it said `idle`, and doesn't say it twice. A message written there reaches main also while the terminal talks to another agent, so the page says `write to main to go on` then. When the event stream or a poll of the state fails, the row and the header's words go and the cards' clocks stand still, until a poll succeeds.

**The filter in the browser's menu.** Above the cards: `All 12 · Active 2 · Done 8 · Failed 2`.

| Button | Subagents |
| --- | --- |
| Active | Running, or waiting for an answer |
| Done | Done |
| Failed | All others: failed, stopped, out of steps, without a result |

- The row shows from 4 subagents on, and a button when it has any; the chosen one stays with 0, and the list says `No active subagents`.
- One that waits for an answer shows whatever is chosen or searched for.
- The browser remembers the choice, and `Reset to defaults` clears it.
- A click or a search never sets a running card's clock back.
- From 10 subagents on a search field looks in name, task and model. It isn't remembered.

**In the terminal:** `/agents active`, `done` and `failed`, with the same groups and Tab. A subagent whose custom agent has such a name goes first.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each row of the first table shows what it says, with the texts of the second, for one and for several |
| AC-02 | The row is never wider than the window, wide characters counted, and shortens in the order above; what a task or a name holds is escaped and stays on one line |
| AC-03 | It comes with the event, changes at most once a second, and is gone when the last one is done; what is typed and where the cursor is stay as they are |
| AC-04 | The row of waiting questions goes above it; one that waits for the user is named first, also where names have no room; with fewer than 10 rows, and while a question is asked, it isn't there |
| AC-05 | Esc, the limit of `autoTurns`, `autoTurns: 0`, `/switch` and `/a-NAME` each change the row at once; a message to main brings it back |
| AC-06 | The status line counts as described; `running`, `held` and `names` of `statusline.js` are what they were, and `waitedFor` is new |
| AC-07 | A dumb terminal prints one line for each time that main begins to wait; `-p` prints what it printed before |
| AC-08 | The browser's row and header say the same as the terminal's, count on between two polls, and say nothing once the session can't be reached |
| AC-09 | The menu's filter works as described, also when the counts change under it, and Reset clears it |
| AC-10 | `/agents active\|done\|failed` list their groups, say when one is empty, and give way to a subagent of that name; Tab and `/help` know them |

## Limits

- The watch link has neither message box nor state, only events, so it has no row.
- `-p` has no row: nobody writes to it, and its end says which subagents were stopped.
- A choice in the browser lasts for one address, so only with a fixed `web.port`.
- The page gets the first 300 characters of a task, and searches those.

## Out of scope

- Buttons that act on several subagents at once.
