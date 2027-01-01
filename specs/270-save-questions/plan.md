# Plan 270 — The questions of the other saves

Spec: `spec.md` · Status: In progress · Created: 2027-01-01

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, III, IV | No process; code is checked by the run that there is today, once instead of twice | Yes |
| II | The host writes, after the gate's yes, as before | Yes |
| V | No connection | Yes |
| VI | JSON as before | Yes |
| VII | More is refused and more is said; who decides doesn't change | Yes |
| VIII | The same events; `told` beside the summary for the user's own (spec 268) | Yes |
| IX | No package | Yes |
| X | Each row below has a test | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The diff with every line, folding, what nobody sees, the limit, the number of lines, the fingerprint, the check of JavaScript's line ends | New, `src/agent/askedchange.ts`, out of `pluginstore.ts` |
| Each call's last line | Its own store |
| The second look after the yes | `src/agent/planstate.ts`: one comparison of fingerprints for all five |
| All files or none, with files that go | `putAll` in `src/agent/extensionfiles.ts` |
| The browser | `jharnessCode` in `assets/web/app.js`; the `code` of a question goes, as saves show diffs now |

## What could go wrong, or be attacked

| Case | Answer |
| --- | --- |
| A harmful line above 60,000 blank ones, or above many that say nothing | Folded; 1,500 rows at most |
| An agent saved with `tools` that the last line doesn't name | It names all, last |
| A small change of an agent brings `writeFile` | What is gained stands last |
| `tool:no-new-rights` | Only tools that there are |
| A function's `;` less wakes a regular expression | Every line shows |
| The old text is so long that the question is refused, and the agent learns how long the user's own is | The new text alone decides |
| The user's agent is changed while the question waits | Compared whole, and once more right before the write |
| The disk is full between two files | The old ones are renamed aside and back |
| A tag character or a zero-width space in a skill, which the model reads and the user doesn't see | Written out |
| A delete whose text is very long | The number of lines and a sentence |
