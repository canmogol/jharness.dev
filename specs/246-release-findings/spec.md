# Spec 246 — The findings of the 0.0.7 release test

Status: Done · Phase: Bun · Created: 2026-12-27

## Summary

`findings/v0.0.7.md` lists 21 findings, none of them high. This spec fixes them, but for one. Nothing here adds an option or a setting.

| Finding | Now | After |
| --- | --- | --- |
| F-L01, F-M01 | A terminal that forgets JHarness's scroll region loses the row with `> `, and the cursor stands in the status line | The region is set again before anything scrolls, and the rows at the bottom are drawn again with each prompt and after each word of the window's size |
| F-L02 | The reviewer's check for deleted tests misses a folder above them | It asks, and names a test |
| F-L03 | Sessions open at once lose each other's trust and "always" answers | Each change is made to what the file holds then, one session at a time |
| F-L04 | A `JSON.parse` error in a saved function names a wrong line | The line of the call in the agent's code |
| F-A01, F-M05 | Esc at a question leaves its answers row under the notices | The notices come under the question |
| F-L05 | An engine that is cut short isn't named at the start | It is, as a missing one is; an engine that doesn't start for another reason comes with the advice too |
| F-L06 | An error in an `async` function is lost | The step fails with it when the function's promise is the code's result |
| F-L07 | Without bubblewrap a second notice says that agent code runs | Only the first |
| F-L08, F-A04 | `-p` doesn't say that an `@` file wasn't attached | A line on stderr |
| F-L09 | `/agents` rows are wider than the window | The task is cut to fit |
| F-A02 | A notice, or the next reply with `-p`, is glued to a reply's last line | Each starts on a line of its own |
| F-A03 | Three notices break inside words | They wrap at words |
| F-A05 | A background agent that fails shows `(no reply)` | The reason |
| F-A07 | Without the AppArmor profile the message names the README | It names the user guide's install section, with its address |
| F-M02 | `/follow NAME`: the end line is glued to the reply; joined inside a code block, the block shows the wrong way round | A line of its own; the block shows from its start |
| F-M03 | `/follow all`: the lines around a code block wrap | They fit the window, the agent's name included |
| F-M04 | A `/c-NAME` that doesn't load is an "Unknown command" | The reason, as `/extensions commands` gives it |

## Roadmap items

- The findings of the 0.0.7 release test

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Whatever my terminal does when its window changes, the prompt stays where I type | F-L01, F-M01 |
| — | An answer I gave is kept, however many sessions I have open | F-L03 |
| — | When the agent deletes tests I didn't mention, I'm asked, whatever folder it names | F-L02 |

## Design

- **The region.** A terminal may drop it at any time without a word. So `display.ts` sets it again right before each line end that could scroll: before text above the prompt, before the prompt's block grows, before the line end of a sent message. The cursor may then stand in the status rows, as xterm.js and tmux take rows from the bottom away when a window shrinks. With the whole screen as the region, moving down as many rows as there are status rows and up again pushes the text up just as far as needed, and does nothing on a screen that is right. Each new prompt also draws the status rows again. A word of the window's size that names the same size means that it changed there and back, and is taken as a new size.
- **Answers.** `trusted.json` and `permissions.json` are read, changed and written under a lock on their folder (`flock`), which the system gives back when a program ends. What the file holds counts, not what the session read at its start: an answer another session took back stays taken back. The same lock goes around the changes of `network.rules` and of the user's `settings.json`, which read the file right before they write it and left only a moment open. An answer waits up to two seconds for the lock, with the prompt alive; a typed command (`/network`, `/theme`) 0.2 seconds, and can be typed again. A damaged file isn't written over. Seen beside it: of sessions opened at once in a new home one could end with `EEXIST`, as each made the folders of the prompt's history; whoever comes second now takes them as they are.
- **Deleted tests.** `deleteFolder` lists what it deletes anyway, and that list is bounded. The first test in it goes along with the question. Tests in what a build fills don't count: `node_modules`, `target` beside a `pom.xml` or `Cargo.toml`, and `build` beside a `build.gradle` or `build.gradle.kts` (the last added on 2026-12-28, accepted by the user). A `target` or `build` elsewhere is an ordinary folder. A hidden test isn't named.
- **The line of an error.** The stack names the agent's line for every error, so it goes first; the error's own line counts only when it is the agent's code that it is in.
- **Esc at a question.** From the stop until the question left the screen, everybody's text waits.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | After the terminal dropped the scroll region, without any word to JHarness, a message, a command with a background reply, `/clear` and text above the prompt leave the input row above the status rows, with the cursor on it |
| AC-02 | The same when the window's size changed there and back, in a terminal that took the bottom rows away, with one SIGWINCH and with none |
| AC-03 | On a terminal that keeps the region the screen and the lines that scrolled off are the same as before, also with several status rows, long lines, completion lists, questions, `/follow` and `/view` |
| AC-04 | Trust answers and "always" answers of sessions open at once are all kept; an answer that another session changed meanwhile isn't brought back; a damaged file stays as it is. An "always" that can't be saved counts for this session, the approved call runs, and a notice in the terminal and the log says that it wasn't saved and why; a trust answer that can't be saved ends the start with exit code 2, as in 0.0.7, and says what to do |
| AC-05 | Processes that change `trusted.json`, `permissions.json`, `network.rules` and `settings.json` at the same moment lose no change, and sessions that open at the same moment in a new home all open |
| AC-06 | Deleting a folder above tests asks, in the mode `auto` too, with `rule check test-delete` and a test's name, unless the request asks to delete that folder or tests; build folders don't count, and a hidden name isn't shown |
| AC-07 | An error in a saved function or in the helpers names the line of the agent's code that called it, a `JSON.parse` error included; a syntax error of the agent's code its own line |
| AC-08 | After Esc at a question every notice prints below the question and its answers row |
| AC-09 | An engine whose file is shorter than its headers say is named at the start with the install command, on Linux and macOS; an engine that doesn't start for another reason gives a step that names the install command |
| AC-10 | A run whose result is a rejected promise that the code didn't catch fails with its reason and line |
| AC-11 | Without bubblewrap the notice about the hard memory limit doesn't come |
| AC-12 | `-p` says on stderr which `@` paths weren't attached and why, in each output format; those that the file policy refuses are counted and not named, as the output of `-p` often goes to logs |
| AC-13 | A row of `/agents` fits a window of 100 columns or more |
| AC-14 | A notice after a reply without a line end, the end line in `/follow NAME`, and with `-p` the next reply of the same run start on a line of their own |
| AC-15 | The hook's notice, the `[no_action: …]` line and the question's `Reviewer:` line wrap at words |
| AC-16 | A background agent that failed shows its error, also when it had written something |
| AC-17 | The message about user namespaces names the user guide's install section with its address |
| AC-18 | `/follow NAME` and `/follow all`, begun while a code block streams, show the block from its first line; with `/follow all` its lines fit the window |
| AC-19 | `/c-NAME` of a file that doesn't load says why |

## Independent review

| Finding | Answer |
| --- | --- |
| F1, medium: a yes whose rule can't be saved failed the call, and the rule stayed in memory without a word | Fixed (AC-04) |
| F2, F3: the locks of `settings.json` and of a host's "always" could be taken out unseen | Tests that fail without them (AC-05) |
| F4: any folder called `target` counted as build output | Only beside its build file (AC-06) |
| F5: a promise that the code caught failed the step | Fixed: the runtime tells after a turn of its loop which ones nobody caught; only a run with such a result takes that turn (AC-10) |
| F6: a lock held elsewhere stopped the prompt for two seconds, and the trust question ended the program | Answers wait beside the prompt. The start still ends, as in 0.0.7 when the file couldn't be written, and says what to do (AC-04) |
| F7: in a window of two rows the first line of a reply was written over the status line | Fixed: one row is no region (AC-03) |
| `DOWN` in `resize` | Taken out: the status rows are drawn after it, which does the same |
| The guard in `hold()` | Kept, with a test: a question stopped before it shows |

## Out of scope

- **F-A06**, the empty rows between the prompt and the status line after the width changed: to close them JHarness must ask the terminal where the cursor is while the user types. The next output closes them.
- A rejected promise that isn't the code's result, such as `main();` followed by another line: the engine could tell of it now, but a step whose result is good would then fail; that is a question of its own.
- `/c-NAME` of a broken file with `-p`: it goes to the model as text, as in 0.0.6.
- An answer given in one session isn't used by another that is open already; it asks once more, as before.
- `await` outside a function, `/network` naming a host twice, and the other remarks in the notes of `findings/v0.0.7.md`: no findings.
