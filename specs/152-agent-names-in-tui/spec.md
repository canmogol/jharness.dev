# Spec 152 — Agent names in the terminal

Status: Draft · Phase: After v0.1 · Created: 2026-12-12

## Summary

A subagent the user starts with `/a-tester Hi` runs as the custom agent `tester`, but the terminal shows only `sub-27`. It now goes by its name, name first, where the user talks to it: the prompt, the `/switch` line, the status line, and its start and done lines on the main view. Subagents without a name of their own keep `sub-N`. In the same place a bug is fixed: after `/switch` to a finished subagent, `Its last reply ended with: done` showed its status, not its reply.

## Roadmap items

- Terminal: a subagent that runs as a custom agent goes by its name, name first: the `tester (sub-27)> ` prompt, the `/switch` line, the status line, its start and done lines; the line after `/switch` shows the end of its last reply (D-188, spec 152)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see the name of the agent I started, not only its number | User, 2026-12-12 ("Do you think it is better to see `sub-27(tester)>` instead of `sub-27`?"; agreed to name first) |
| — | After `/switch` I see how its last reply ended | The same session: `Its last reply ended with: done`, while the reply ended "Tell me what to run: both parts, or only the backend, …" |

## Where

| Where | Now | New |
| --- | --- | --- |
| Prompt while switched | `sub-27> ` | `tester (sub-27)> ` |
| `/switch` line | `Talking to sub-27 (Hi). Your messages go to it …` | `Talking to tester (sub-27). Your messages go to it …` |
| Status line segment | `· sub-27 ·` | `· tester ·` |
| Start line on main | `▸ [sub-27] started in the background as tester: Hi (/follow sub-27 to watch)` | `▸ [tester] started in the background: Hi (/follow sub-27 to watch)` |
| Done line of a `/a-NAME` run | `▸ [sub-27] done after 0 steps (/agents sub-27 shows its events)` | `▸ [tester] done after 0 steps (/agents sub-27 shows its events)` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A subagent's name is its custom agent's (`customAgent`), the one the browser's agent card shows (spec 140), whether the user started it with `/a-NAME` or the model with `api.spawnAgent`. `default`, `main`, `all` and `sub-N` aren't names: such a subagent goes by `sub-N` and every line stays as before. |
| AC-02 | After `/switch tester` (or `/switch sub-27`) the prompt is `tester (sub-27)> ` and the line is `Talking to tester (sub-27). Your messages go to it and its questions come to you; /switch main goes back.`, without the task text. An unnamed one keeps `sub-27> ` and `Talking to sub-27 (TASK). …`. `/switch main` gives `> ` back. |
| AC-03 | While the prompt talks to a named subagent the status line's agent item is its name, `tester`; for an unnamed one `sub-27`; `main` otherwise. The status script's JSON keeps `agent: "sub-27"`. |
| AC-04 | The name drops control, format and space characters (ESC, bidi marks, newlines), and one over 20 characters is cut to 19 and `…`, so `NAME (sub-NNN)> ` stays under 33 columns at 80. Custom agent names are `[a-z0-9-]{1,40}` already; this guards names from elsewhere. |
| AC-05 | On the main view a named subagent's start line is `▸ [tester] started[ in the background]: TASK (/follow sub-27 to watch)`, without `as tester`, and the done line of one the user started is `▸ [tester] done after N steps (/agents sub-27 shows its events)`. The hints keep `sub-N`, which always finds the one subagent. |
| AC-06 | After `/switch` to a finished subagent the dim line is `Its last reply ended with: LINE`, LINE being the last line of its last reply with text (code fences skipped), on one line without control characters and cut from the left with `…` to fit the terminal's width (at least 20 characters). With no reply text it is `Its last turn ended: STATUS.` (`done`, `max steps`, …). Regression test first. |
| AC-07 | Tests: `TuiTest` (the switch, the prompt, the status line, the start and done lines, the reply line, names and cuts); `tui-tmux-check.py` checks `/a-tester Hi` and `/switch tester` at 80x24. The user guide, manual checks, D-188, Q199 and the roadmap say so. |

## Out of scope

- Other lines that name a subagent: its questions (`▸ [sub-27] is waiting for you …` and the row of waiting questions), `/follow` headers, `Back to the main agent; sub-27 keeps …`, `/agents` (its `CUSTOM` column shows the name already), its steps while followed.
- The browser view, whose cards show the name already.
- Renaming subagents in events, the log or `api.agents()`.

## Dependencies and assumptions

- Custom agents and `/a-NAME` (specs 025, 072), `/switch` (spec 032), the status line (spec 067), custom agent names in commands (spec 094), the main view rule (spec 141), agent cards (spec 140).

## Open questions

None.
