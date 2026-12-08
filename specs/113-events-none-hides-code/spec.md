# Spec 113 — `/events none` shows only the replies

Status: Draft · Phase: After v0.1 · Created: 2026-12-08

## Summary

`/events none` hides the step lines, but the code the agent runs still shows as `── code 4 · js ───` blocks. At `none` the TUI now shows only the replies:

| Level | Shows |
| --- | --- |
| `none` | Only the replies: no code blocks, no step lines (new: code is hidden too) |
| `steps` (default) | Replies, code blocks and step lines, as today |
| `all` | Everything above, plus every event |

## Roadmap items

- `/events none` shows only the replies: the code the agent runs is hidden too (D-147, spec 113)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I can read only the agent's answers, without its code and steps | User, 2026-12-08 ("Is it possible to hide all the following?"; "using /events command for showing and hiding the code"; "That works. Write spec 113") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | At `none` (`/events none` or `"ui": {"events": "none"}`), a reply's `js` and `javascript` blocks, the code the agent runs, don't show, fences included; nor do step lines, as before, nor a step's error. Diffs of changed files and questions still show. |
| AC-02 | Other code blocks (`json`, `java`, unlabelled) still show. A hidden block keeps its number, so `/copy N` takes it and later blocks keep theirs. |
| AC-03 | Hiding a block leaves no pile of blank lines: a blank line after another is dropped while code is hidden. |
| AC-04 | `steps` and `all` show what they show today; switching level takes effect from the next line. `/events none` says what it hides. |
| AC-05 | `/help`, the README, the user guide, D-147, Q158 and the roadmap say so. |
| AC-06 | Fix: a reply that ends without a newline (often a closing fence) ends its line, so the next reply never starts in the last column of the fence's line, as the user saw at `none`. |

## Out of scope

- A `/code` command or a `ui.code` setting (the user: "it is confusing").
- The browser view and `-p` output.

## Dependencies and assumptions

- `JsBlocks` (the code that runs is a reply's `js` block) and code block numbering (spec 068).

## Open questions

None.
