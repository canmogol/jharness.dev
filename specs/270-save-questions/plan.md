# Plan 270 — The questions of the other saves

Spec: `spec.md` · Status: Done · Created: 2027-01-01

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
| A delete whose text is very long | Its first rows, and how many lines more |
| A project's hook reads what is in the user's own files, or how long it is | It gets neither the diff nor the whole summary |

## Found and tried

- 56 faults planted by hand. 51 were noticed at once. Four have a test now: blank lines that aren't folded where the new text shows alone, a project's refusal without its last line, a fingerprint without the summary, and a name of the user's own that a deny list hides. The fifth was in a branch that nothing used, which is gone.
- Against 0.0.6, 2,500 random scenes of saving and listing: what differs by this spec is a file that was a link or a folder and is refused before the question, a file's mode that stays, a function that isn't UTF-8 text and can be deleted now, a lone `\r` in code, and the two new fields of `function.changed`.
- A hook that gets the largest skill, 90,000 blank lines and its diff, still runs.

## After the review

| Found | Now |
| --- | --- |
| A delete that was too long had no diff, and both views fell back to the text for hooks: whole, unfolded, with its invisible characters | Its first rows and how many lines more; no view looks at that text for a save or a delete |
| A function that a subagent saved showed as the main agent's | As the one's who saved it |
| `helpers.js` went without a word when the lines that go weren't shown | Each such file is named, with its lines |
| An agent's last line left out its code and its steps | It has both |
| A project's hook read the old text of the user's own files in the diff | Not the diff, and nothing else that tells of it |
| A long project function was refused where nobody is asked | Only where someone is |
| A command's and a function's file lost its mode | It keeps it |
| A long delete named no file that its rows didn't reach, and showed nothing of a line longer than they are | Each file is named, and the line shows as far as the rows go |
