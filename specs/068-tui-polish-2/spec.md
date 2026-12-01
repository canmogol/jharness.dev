# Spec 068 — TUI polish 2: no delta flood, the waiting questions, code blocks and /copy

Status: In progress · Phase: P4 · Created: 2026-12-01

## Summary

Three improvements to the terminal UI, from the user's reports (2026-12-01):

- **No delta flood.** With `/events all`, every token a background subagent streamed was its own event line, and four subagents thinking at once filled the screen with fragments. Streamed chunks no longer show as events; one line per response says how much the model thought. Every event line names its agent, `[main]` included.
- **The waiting questions.** While questions wait for an answer, a row at the bottom says how many and who asks, with each question's summary, until they are answered.
- **Code blocks and `/copy`.** A code block's fences become a numbered top line and a bottom line, with nothing to the left of the code, so a mouse selection copies only code. `/copy` puts the last reply, a code block by number, or the last code block on the clipboard, also over SSH.

Decision D-101.

## Roadmap items

- TUI polish 2 (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Read the events of several background subagents without token fragments | User report, 2026-12-01 |
| — | See at a glance how many questions wait for me, and from whom | User request, 2026-12-01 |
| — | Copy a code block or the model's reply without the TUI's decorations | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `model.delta` and `model.thinking_delta` never show as event lines, for any agent at any event level. `model.completed` gets `thinkingChars` when the model thought; its event line shows that count instead of the thinking text. With `/events all` every event line starts with its agent: `· [main] …`, `· [sub-2] …`. |
| AC-02 | While any question waits for an answer from an agent the prompt doesn't talk to, a row above the status line says `? N waiting: AGENT (SUMMARY) · …  /answer NAME` (the name itself when one waits), oldest first, cut to the width with `+K more`. It goes when none waits, follows a resize, and shows even with `ui.statusLine` off. Without that row (a dumb terminal), the one-off `is waiting for you` lines print as before. |
| AC-03 | On a color terminal a code block's opening fence becomes a dim line `── code N · LANG ───…` and its closing fence a dim `───…`, one column short of the width. Code lines print as written, with nothing before them. N counts code blocks for the whole session. Without color the fences print as written. |
| AC-04 | `/copy` copies the last reply's Markdown; `/copy N` code block N; `/copy code` the last code block. It writes OSC 52 to the terminal and prints `▸ copied code 3 (12 lines)`. It refuses more than 1 MB and names a block that is gone. Tab completes `code` and the block numbers, newest first. |
| AC-05 | User guide, D-101, Q110, roadmap. |

## Out of scope

- A clipboard fallback for terminals without OSC 52 (a file, `pbcopy`); with the gutter gone, the mouse works there.
- Clickable copy links (OSC 8) and mouse reporting: both were weighed and rejected (D-101).
- Answering questions from the waiting row: `/answer` still does it.

## Dependencies and assumptions

- Specs 033 (held questions), 042 (status line), 055 (live prompt), 067 (questions at once).
- JLine's status area draws more than one line and keeps them at the bottom across a resize.

## Open questions

None. The user chose on 2026-12-01: numbers for the whole session, one line per response for the thinking, the waiting row at the bottom rather than a side panel, and no gutter.
