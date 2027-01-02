# Plan 268 — api.savePlugin

Spec: `spec.md` · Status: Done · Created: 2027-01-01

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, IV | No new process but the engine's own run that checks `plugin.js`, as at each load | Yes |
| II | One more `api` method, through the gate; the host writes | Yes |
| III | The check and the plugin run with the `plugin` profile and its limits | Yes |
| V | No connection | Yes |
| VI | The request and the answer are JSON | Yes |
| VII | Always asked, plan mode and untrusted projects refused; no mode or saved rule answers | Yes |
| VIII | `plugins.saved`, then the reload's events | Yes |
| IX | No package | Yes |
| X | Each row below has a test | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Checks the request, makes the question, writes | New, `src/agent/pluginstore.ts` |
| The second check after the yes | `src/agent/planstate.ts`, `src/host/planning.ts`, as for the other saves, and a fingerprint of all that was shown and of both files |
| The call | `src/host/api/extensions.ts`, `src/host/hostapi.ts`, `src/engine/worker/shim.txt`, `assets/api.d.ts` |
| A diff with every line | `src/host/diffs.ts`: the limits become an argument |
| One plugin loaded again, off stays off, the first run's outcome | `src/agent/pluginrunner.ts`, `pluginrun.ts` |
| Both files or none | `src/agent/extensionfiles.ts`: `putAll` beside `put` |
| No plugin calls it | `BARRED` in `src/agent/pluginlibrary.ts` |
| The refusal's words | `src/security/filepolicy.ts`: `saveHint` |
| Long lines wrap in the browser's question | `assets/web/app.css`: a tail beyond the card's edge is one that nobody reads |

## What could go wrong, or be attacked

What an attacker wants: code of their own that runs at each event with the session's rights, after one tired yes.

| Case | Answer |
| --- | --- |
| A small fix also asks for `writeFile` | The summary, the last line before the yes, names it |
| `file.*` becomes `*`, or `tool:maven` becomes `tool` | Gains are counted by what a pattern covers, not by its text |
| `plugin.json` says `tools` twice, or with escapes | The words come from the parsed file, and the file is written by the host from the object |
| The bad line is number 201, or behind 2,000 spaces | No line and no character is cut; long lines wrap in both views; what is too long to show is refused |
| `// harmless\u2028evil()` | Such line ends are refused in code |
| Hidden identifiers, direction marks | Written out |
| `git switch` brought another `plugin.js` that isn't loaded yet; the question is about `plugin.json` only | What runs isn't what is there, so both files show with every line, and all rights count as gained |
| The file changes while the question waits, outside the lines shown | The fingerprint covers whole files, and they are read once more right before the write |
| The submitted code acts while it is checked | The loader's own first run: every `api` call is refused |
| A narrowed agent saves a plugin with more tools, or changes the code of one that has them | The saved plugin's tools have to be within the caller's |
| A plugin rewrites itself or another | `savePlugin` can't be in `tools`, and the gate refuses it |
| Guessing at the user's own plugin with `oldText` in a run that nobody watches | Refused for `user` |
| A link for the folder or a file | Folders are opened one in the other, none through a link; only plain files are replaced |
| A yes to one plugin loads others | Only this one is loaded |
| A plugin's error text speaks to the agent | Only the first run's error of a plugin whose code the agent wrote and the user read, cut to 500 characters |

## Found and tried

- 30 faults planted by hand, one at a time. 26 were noticed at once. Four weren't, and have a test now: a right that a wider old one covers, a long line in `plugin.json`, a file that changed but reads the same in the question, and one that changed between the second check and the write.
- In Chromium a line of 900 spaces and a word was 5,726 pixels wide in a card of 676; now it wraps.
- The built program, with a replay: the refused `editFile` names the call, and in `-p` the save is refused, with and without trust.
- 8,032 random diffs are those of 0.0.6 to the letter, after the limits became an argument.
- The system prompt is 160 characters longer: one line for the method and two names for `api.help`.

## After the review

| Found | Now |
| --- | --- |
| 60,000 blank lines pushed a line out of the terminal's memory | The summary says how many lines come and go, blank ones are folded, and a question has 1,000 rows at most |
| A method or event that doesn't exist could say something in the summary, and long event names pushed the methods away | Only names that exist; the methods last, five events |
| The next row of a long line could look like a line of its own, in every question; tabs hid what followed them | JHarness breaks the lines and marks each next row |
| Between the write and the start another text could take the place | The texts that were approved start, or nothing |
| A comment's end could be moved by a small change, and what it held became code | Every line shows then |
| Errors, the length and the refusal's summary told of a plugin of the user's own | The user reads them, the agent doesn't |
| `init` that fails at once with `failuresToDisable: 1` read as `started`; a plugin that was turned off came back after a version that didn't load | Both settled |
| `+++x` in a hunk was colored as a file's name; right-to-left letters reordered code in the browser; U+2800 and its like showed as spaces | By place; strictly left to right; written out |
| Putting the old text back needed room on the disk, and lost the mode and the first error | Renames alone |

The second look:

| Found | Now |
| --- | --- |
| `plugin.NAME.any-words` was still taken as an event | Refused: such events reach no plugin |
| A change that touches no comment can wake one, by a semicolon or a brace | The whole code is looked at, old and new |
| 1,000 rows at 80 columns are 2,000 in half a window | 1,500 rows, counted at 40 columns |
| The limit, "nothing would change" and the manifest told what is in the user's own files, in `-p` without anyone noticing | One sentence for all, and no look at the files where nobody is asked |
| A project's plugin that follows `session.*` heard the notice for the user | It is marked as private, and plugins don't get it |
| Hebrew and Arabic prose read backwards | Strict order for code only |
| A command's or an agent's text had no set-in rows in the browser | It has |

The third look:

| Found | Now |
| --- | --- |
| A regular expression is a text too: a semicolon or a brace less wakes what is in it, and nothing in the code gives it away | No search for signs. Every line of the code shows when it changes |
| Translations and other files of texts read backwards in the browser | Strict order for program code and for `.jharness/` alone |
| A plugin that follows `*` read the number of lines and the rights of the user's own plugin in the question's events | Plugins get the words that the agent gets; the log and the views have both |

- Planted again: 39 of the reviewer's faults, those whose lines are still there, and 69 in what is new. What went unnoticed has a test now, but for four that change nothing that anyone can see: the fingerprint without the old texts or without the new ones (each says what the other does), without the sentence that goes with the diff, and a file written again with the text that it has.
- In a terminal of 80 columns, tmux, the built program: the line before 60,000 blank ones is on the screen; the next row of a padded line begins with `>`; what follows 300 tabs shows.
- In Chromium: a line with Hebrew letters reads in the order of its text, and 3,000 spaces before a call show as rows that are set in.
- After the second look 28 more, six of them ones that the reviewer had seen pass: one went unnoticed, a background subagent's save of a plugin of the user's own that is refused although its question would be held. It has a test.
- In three browsers: a Hebrew README reads as it is written, and the next row of a command's long line is set in.
- After the third look 18 more: one went unnoticed, a `plugin.json` that doesn't change and isn't shown although it starts with the yes. It has a test.
