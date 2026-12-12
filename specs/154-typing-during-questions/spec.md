# Spec 154 — No keys lost when a question appears

Status: Done · Phase: After v0.1 · Created: 2026-12-12

## Summary

`TuiLiveTest.aMainQuestionShowsAtOnceAndTheTypingComesBack` failed twice on CI on 2026-12-12 (a pull request's macOS JVM job, master's Linux JVM job): `the typing came back ==> expected: <[write it, draft two]> but was: <[write it, two]>`. The keys `draft` vanished. This is a product bug, not only a flaky test: keys typed around the moment a question takes the prompt can be dropped.

**Cause.** When the main agent's question takes the prompt, the prompt's read is woken and ends with the text it read (spec 067); `/answer main` then asks the question in raw mode and starts an Esc watcher (`EscWatcher`) whose Esc does nothing. The watcher reads every key from the terminal and dropped every key that wasn't Esc. So:

1. Keys in the terminal's input that the prompt hadn't read when the question took over were dropped. That happens when the prompt starts reading late after Enter on a busy machine (spec 084 saw reads start over 500 ms late on CI; the loop then asks without reading at all), or when the keys arrive just as the read is woken (JLine's read takes all pending input first, but a wake that lands while it waits ends it before keys that come at the same moment). In the CI failure the whole of `draft` went this way.
2. After the answer the watcher resumed until `/answer` closed it, so keys typed right after `y` were dropped too.

`/switch` to a running subagent had the same drop for every key typed during its turn, and started its watcher only after `attend()` had let a held question ask, so the watcher and the question could read each other's keys. `/follow` and a turn with a switched-to subagent dropped keys the same way.

**Fix.** The watcher keeps every key but Esc and hands them, in order, to the next prompt, which holds them as text to edit under a dim line, `Typed while it ran; Enter sends it.`; nothing typed ahead is sent (the user chose this on 2026-12-12: typed-ahead Enter must not send). A pause for a question first takes the keys already typed, so the question reads only keys typed after it started asking; `/switch` starts its watcher first.

**Enter in typed-ahead keys.** It joins the text before and after it with one space, and a last Enter adds nothing: `fix it⏎and the docs⏎` comes back as `fix it and the docs`. Stopping at the first Enter would hide what came after it, or put it somewhere the user can't see; one line keeps every key typed, in order, where the user reads it before pressing Enter.

## Roadmap items

- No typed key lost when a question takes the prompt or after its answer, nor while a watched subagent's turn runs: the Esc watcher keeps the keys for the next prompt (D-190, spec 154)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | What I type as a question appears, or right after I answer it, isn't lost | CI failures, 2026-12-12; the TUI rule (nothing swallows keys) |
| — | What I type while a subagent I switched to runs is in its prompt when its turn ends | Found with the cause, 2026-12-12 |
| — | Nothing I typed ahead is sent until I press Enter at the prompt | User, 2026-12-12 (typed-ahead Enter must not send) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Keys typed while the main agent's question takes the prompt, after the prompt stopped reading and before the question reads, come back in the prompt after the answer, after the restored text, in the order typed, as text; the answer is only what was typed after the question started asking. A test fixes that order with hooks (no sleeps) and fails on the code before this spec. |
| AC-02 | Keys typed right after an answer, before the next prompt reads, reach that prompt as text. Pausing the watcher for a question first takes the keys already typed; stopping it takes the keys still waiting. |
| AC-03 | The watcher keeps text, Enter, Tab and Backspace, in order, at most 64 KiB; it drops Esc (which still acts), the rest of an escape sequence after it, and other control keys (Ctrl-D, Ctrl-C). |
| AC-04 | After `/switch` to a running subagent, keys typed before its question and after its answer come to its prompt when its turn ends; its question reads only its answer. The watcher starts before the held question can ask. A test fails on the code before this spec. |
| AC-05 | Every wait stays bounded (a pause 700 ms, a close 500 ms, taking pending keys 200 ms); no new lock is taken with JLine's or the status rows' lock. The old test passes 200 runs in a row, also under CPU load; the full build passes; docs: D-190, Q201, roadmap, user guide, manual checks run log. |
| AC-06 | Typed-ahead keys never act: the prompt holds them as one line of text (Enter joins with a space, a last Enter adds nothing, Backspace edits, Tab is a space), so nothing typed ahead starts a turn, answers a question or runs a command (`/quit` stays text). One dim line `Typed while it ran; Enter sends it.` shows above that prompt when there is text. A test types `now fix the tests` and Enter during a switched-to subagent's turn: nothing is sent, the prompt holds the text, and one Enter sends it once. |

## Out of scope

- **Arrow keys stop a watched turn.** The watcher treats any Esc as Esc, as before; only the rest of the sequence is now dropped instead of typed.
- **Keys JLine had already taken into its own key buffer** (a part of a key sequence) when the prompt's read ended. They go to the next read on the same line reader, as before.
- **Dumb terminals.** No watcher runs there; keys wait in the input as before.

## Dependencies and assumptions

- Specs 055, 067, 084 (D-088, D-100, D-117); spec 147's deadlock fix (no new lock).

## Open questions

None.
