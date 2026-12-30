# Plan 255 — One check for git's words

Spec: `spec.md` · Status: Done · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I | No process, server or runtime is added | Yes |
| II, IV | The same typed git calls through `ProcessRunner`; one lookup less for a failed `add` | Yes |
| III | The engine isn't touched | Yes |
| V | No connection | Yes |
| VI | Strings only | Yes |
| VII | More names are hidden than before. What shows again (the rest of a failed run's message, refs) names no file | Yes |
| VIII | No new action. git's own events stay as they are | Yes |
| IX | No package | Yes |
| X | Each form of a name is a row of a test; the canary gets four rows | Yes |
| XI | This spec; each task names its criteria | Yes |

## Design

| Piece | Where |
| --- | --- |
| The words, moved first without a change | New, `src/process/gitwords.ts`: what `gitoutputfilter.ts` has from `withoutGiven` to `unescaped`. `gitoutputfilter.ts` keeps what is listed and what is printed |
| The check of a line | `mentions`: starts and ends by kind of character, the text between two quotes, colors taken out |
| The check of a text | `GitWords`: finds the repository's top, then the names over several lines, then each line. For results (`withoutHiddenNames`), and `message` for refusals. `#why`, `#line` and `GitWorkFiles.#withoutHidden` go |
| What isn't a name | Places in the line: a stretch inside one is passed over, and none goes over the remote's address. Nothing is cut out |
| Whose line it is | One pass over the whole text finds the line from which on all may be a server's; that place goes along through every cut and replacement |
| `..`, `.git/worktrees` | `filesNamed` |
| The lock's line | `gitclosing.ts` asks the same function about the path; the user still reads it whole |
| A remote's address | An exception that holds it, as `GitSaid` holds git's words; `#telling`, through which every public call goes, says what may be shown |
| Canary | `test/security/leakremote.ts` |

## What could go wrong

| Case | Answer |
| --- | --- |
| Too much is hidden, and the agent tries around | A table of ordinary messages, with the default list and with names in the address and the refs |
| More places where a name may end mean more looks, so less text fits the bounds | Blanks and git's label start no name. Measured before and after |
| `add` decides by the lines that are left whether only hidden files are to blame | It passes over replaced lines, with a label too; a test has both |
| A label makes a replaced line look like the start of another message | The names over several lines are looked for before the labels are read |
| A server writes git's forms, refs, `fatal:` or half a refused line | It gets no form at all after those; `remote:` lines never had one |
| A server puts a hidden name next to the branch or the address | Only the word itself is passed over |
| Characters of two units | A name never starts or ends inside one |
| Text to slow the check down | One pass for the places; 24 ends a start, as before; every try counts, by its length, towards a limit of the call (`namechecks.ts`) |
| The remote is `file://`, relative, `ext::…`, or has `%`-escapes | Read as a path, as it is and with the escapes undone |

## Measured (T001 and T010, 2026-12-30)

What is shown of a server's text with nothing hidden in it, the default deny list, a Linux server, median of 3, before and after:

| Text | 30,000 characters, before | After | 150,000 characters, before | After |
| --- | --- | --- | --- | --- |
| Prose of ever new words | 2.4 s, 24% of the lines | 2.0 s, 31% | 2.3 s, 5% | 2.0 s, 6% |
| Prose of 300 words | 2.3 s, 31% | 2.1 s, 39% | 2.2 s, 6% | 2.4 s, 8% |
| JSON | 2.4 s, 7% | 2.1 s, 6% | 2.2 s, 1% | 2.1 s, 1% |
| Numbers with commas | 2.2 s, 20% | 2.0 s, 25% | 2.3 s, 4% | 2.0 s, 5% |
| `git log --stat` | 1.8 s, 100% | 0.5 s, 100% | 2.8 s, 55% | 2.3 s, 100% |

In a workspace two folders below the repository's top, of the last 30,000 characters of a text:

| Text | Before | After |
| --- | --- | --- |
| Prose of ever new words, short lines | 2.6 s, 35% | 3.4 s, 47% |
| Prose of 300 words | 3.0 s, 38% | 2.9 s, 55% |
| Files too large, one a line | 3.1 s, 40% | 3.2 s, 100% |
| Links | 0.9 s, 100% | 2.0 s, 100% |

- **What a name costs.** A question to the file policy took 0.20 ms, half of it for the errors of looks at what isn't there; now 0.10 ms, as the look says so without one (`src/events/files.ts`), for searches and listings too. A name below the top was asked about three times, twice as the same path; now twice.
- **git's last lines.** The last 8 lines are looked at first of all, before the names over several lines, which could use the bounds up. One of them isn't shown when it turns out to be a part of such a name, when it was cut off or is over 4,096 characters, or when a line behind it uses up the bounds by itself.
- No name starts at a blank or in git's label any more; that makes up for the new places where one may end.
- **Texts made to slow the check down.** At the review's head one line of 4,012 characters took 19 s: a name could start behind each of 1,980 slashes, and tries that were answered from memory didn't count. Now every try counts. 22 such texts of 150,000 characters are tests, at most 2.5 s; 160 made at random took at most 2.7 s, and 120 below the top 5.0 s.
