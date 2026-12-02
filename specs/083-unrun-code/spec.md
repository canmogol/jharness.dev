# Spec 083 — Code that didn't run

Status: Done · Phase: After v0.1 · Created: 2026-12-02

## Summary

The agent runs only a fenced block marked `js`. When a model writes its code as plain text, or in a block with no label, the reply has no block to run, so the loop takes it as the final answer and the turn ends with nothing done. The user saw it with Sonnet: `const r = api.readFile("…README.md"); …` followed by an empty block, then the prompt again. This spec catches that case: when a reply with no `js` block holds code that calls the api, the loop sends the model one correction instead of ending the turn.

## Roadmap items

- Code that didn't run gets one correction instead of ending the turn (D-116)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When the model forgets the js fence, the agent still does what I asked | User report, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A reply with no `js` (or `javascript`) block is checked for code that meant to run: a fenced block with another label or none whose body calls `api.NAME(`, or a line outside any block that starts like code calling the api (`const x = api.readFile(…)`, `api.writeFile(…)`, `await api.…(`, `JSON.parse(api.…(`). Prose that names a call, and inline code such as `` `api.readFile(path)` ``, don't count. |
| AC-02 | Such a reply gets one correction a turn: the loop adds a message saying the code didn't run and why (`code outside a code block`, `a code block with no js label`, `a code block marked ts, not js`), shows the form that runs, and asks the model to send it again or to reply without code if it meant to finish. The correction isn't a step. A second such reply in the same turn ends the turn as before. |
| AC-03 | Each correction publishes `loop.nudged` (`reason`). The terminal UI shows `▸ that code didn't run (REASON); asking for it in a js block` (dim), and `jharness log` shows it. |
| AC-04 | Tests cover AC-01 to AC-03; the full build passes on Linux and macOS; docs: user guide, D-116, Q127, roadmap. |

## Out of scope

- **Running code from another block kind.** A `ts` or unlabelled block might not be meant to run; asking keeps the model in charge.
- **More than one correction a turn.** A model that keeps missing the fence ends the turn, so a loop can't spin.

## Dependencies and assumptions

- D-002, D-007; spec 008 (one js block a reply).

## Open questions

None. The user reported the case on 2026-12-02 and accepted the recommended options while away.
