# Spec 141 — The main view shows only the main agent

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The browser's agent filter on **main** shows only the main agent's lines. The terminal's main view also printed subagents' output: a foreground subagent's step lines (`▸ [sub-1] step 3: running …`), its diffs with no label (they looked like main's) and background subagents' end lines. Both now follow the browser's rule: the main view shows main's own output, one start line per subagent and anything the user must act on. `/follow sub-N` shows a subagent's steps and diffs, now for a foreground one too, during the main turn that waits for it.

## Roadmap items

- The terminal's main view shows only the main agent, as the browser's "main" filter: a subagent's start line and questions, its steps and diffs in `/follow sub-N` (foreground ones too) and `/agents sub-N` (D-176, spec 141)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | On the main view I see what the main agent does, not a subagent's steps and diffs mixed in as if they were main's | User, 2026-12-11 ("Browser's rule") |

## What the main view shows

For a subagent that isn't followed (`/follow` or `/switch`):

| Event | Terminal | Browser "main" |
| --- | --- | --- |
| `subagent.started`, `subagent.continued` | `▸ [sub-1] started: TASK (/follow sub-1 to watch)`; `in the background` for one; `continued: MESSAGE (/follow sub-1 to watch)` | `[sub-1] ▸ started: TASK (Agent: sub-1 shows its steps)`; `continued: …` |
| `subagent.waiting` | `▸ [sub-1] is waiting for you: … (/answer sub-1 to answer)`, or the row of waiting questions | `[sub-1] ▸ is waiting for you: …` |
| `subagent.wait_ended` with `timeout` | `▸ [sub-1] no one answered in time; that question was denied` | The same line |
| `permission.asked` | Asked by the prompt, as before | `[sub-1] ▸ asked: …` |
| `git.credentials_needed` | The notice | Not shown (as before) |
| `subagent.completed` | Only for one started with `/a-NAME`: its end line and reply | Not shown |
| Steps, results, diffs, todos, processes, compaction, reviewer lines, its reply | Not shown | Not shown |

`/events none` hides the start lines, as it hid them before; `/events all` still prints every event line. The browser's **all** and **sub-N** filters don't change.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On the terminal's main view a subagent that isn't followed prints only the lines of the table: no step lines, no step errors, no diff, no end line (except for an `/a-NAME` subagent), whether it runs in the foreground or the background. |
| AC-02 | A followed subagent (`/follow`, `/switch`) prints its reply, steps, results, diffs and end line, as before. |
| AC-03 | A subagent's diff not shown on main still clears the diff its question showed, so main's next change of that file prints. |
| AC-04 | A subagent's question (`subagent.waiting`), its timeout and a missing git token show on main in the terminal; its question, `permission.asked` and timeout show on the browser's **main**. |
| AC-05 | `/follow sub-N` follows a running foreground subagent during the main turn that waits for it (it doesn't wait for the turn); `/follow` alone picks the only running subagent. A question that waits for the user ends the watch with `A question waits for you; stopped following sub-N (/follow sub-N to watch again).` |
| AC-06 | The browser's **main** filter shows each subagent's start and follow-up line, its questions and timeouts, and none of its other lines; **all** and **sub-N** are unchanged. |
| AC-07 | `TuiTest` covers AC-01 to AC-05; `tui-tmux-check.py` checks a replayed foreground subagent on main, after `/follow` and in `/agents`; `viewer-check.mjs` checks the **main** filter. `/help`, the user guide, manual checks, D-176, Q187 and the roadmap say so. |

## Out of scope

- Typing to or answering a subagent from the follow view (`/switch`, `/answer` do it).
- A label on main's own diffs.
- Showing `git.credentials_needed` in the browser.

## Dependencies and assumptions

- Subagent lines (spec 026), background subagents (spec 027, D-065), `/follow` (spec 030, D-069), held questions (specs 033, 054, 067, 068), the browser view's agent filter, the main chat never blocks: `/follow` only takes the screen when the user types it.

## Open questions

None.
