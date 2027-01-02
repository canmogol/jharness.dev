# Spec 269 — The line that main goes on names the subagents that finished

Status: Done · Phase: Bun · Created: 2027-01-01

## Summary

When a background subagent ends, the main agent goes on by itself, and the terminal says `▸ the main agent goes on with the finished subagents' replies (Esc stops it)`. Which one finished, and whether it failed, is only in `/agents`: the main view prints an end only for a subagent that the user started. When the replies come with the user's next message, nothing says so at all, and the browser view has no such line. From this spec on one line names them and says how each ended, wherever their replies reach the main agent.

## Roadmap items

- The line that says that the main agent goes on with its subagents' replies names them and how each ended, in the terminal and the browser view, also when the replies come with the user's message (user, 2027-01-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the main agent goes on, I see whose replies it got and at once whether one failed | User, 2027-01-01 |

## Design

**When.** The replies of background subagents reach the main agent at the start of a turn and nowhere else, each once. The line comes from that event, `subagent.delivered`, so it names exactly those; a turn that doesn't start prints none.

| The turn | The line |
| --- | --- |
| Started by itself | `▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies (Esc stops it)` |
| The user's message (`agent.autoTurns` 0 or used up, after Esc, a message queued meanwhile, or a stopped subagent, which starts no turn) | `▸ sub-2 (done, 14 steps) finished; the main agent reads its reply with your message` |

**Who.** By the name that spec 263's row uses: the custom agent's, or `sub-N` when it has none or another one that works or is named here has the same. Names are escaped.

**How it ended.** The words of the browser's cards: `done`, `failed`, `out of steps`, `no result`, `stopped`, `interrupted`; then the steps of its last run, as the row counted them, left out at 0. Those that failed, ran out of steps or gave no result are in the error color, with their parentheses; nothing else is.

**How many.** Up to four names, then `and 3 more (/agents)`. When some are left out, the failed ones come first. The line wraps at the window's width.

**Where else an end shows.** In `/follow all` and `/follow sub-N` a subagent's own end line, `▸ [sub-2] done after 14 steps`, has printed already. Such a one goes by its name alone here, so that nothing is said twice; the line itself stays, as it says what main does now.

**`/events none`** shows the line, as before: the event's level is `none`. It starts on a line of its own there too, when `/follow sub-N` left that subagent's reply without a line end.

**The browser view** shows the same line in **main**, **all** and at each Events level, without `(Esc stops it)` and `(/agents)`, which are the terminal's. It always says how each one ended, as the Agent menu can change what shows at any time. A log from before this spec gives the names alone.

**The event.** `subagent.delivered` keeps `agents` and gets `ended`, a list of `{agent, status, steps}`. Its level is `none`, where 0.0.6 had `all`: a comparison with 0.0.6 shows that and the line as differences.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A turn that starts by itself prints the first line, a turn of the user's message the second, each subagent in exactly one line; no reply handed over, no line |
| AC-02 | Names, ends, steps, one, two, four, five and more as described; only failed ones in the error color; a name can't bring control characters; the line wraps |
| AC-03 | The line names those whose replies are in the request, also one that ends just before it is sent off |
| AC-04 | `/events none` shows it; one whose end line has printed goes by its name alone |
| AC-05 | The browser view says the same words in main and all, and the names alone for an old log |
| AC-06 | The user guide says which ends the main view shows |

## Limits

- A foreground subagent's end still shows nothing on the main view: main waits for it inside its own step, whose result line follows.
- `-p` prints what it printed before; its `stream-json` has the event.
- The page "JHarness message flow" keeps the old line, as it is a recording of 0.0.9.
