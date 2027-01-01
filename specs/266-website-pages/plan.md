# Plan 266 — Two more pages on jharness.dev

Spec: `spec.md` · Status: Done · Created: 2027-01-01

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I–IV | No change to the programs | Yes |
| V | No setting | Yes |
| VI, VII | The recording reads the session log that exists; no new event | Yes |
| VIII, IX | The pages load nothing from another host; the recording talks to 127.0.0.1 and, for Maven's first download, to Maven Central through JHarness's proxy; no package | Yes |
| X | The website check and its cases cover each rule; the recording script's refusals have cases too | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The pages | `website/message-flow.html`, `website/how-its-built.html` |
| Their styles, with the five colors at the top | `website/pages.css`, after `style.css` |
| Their scripts | `website/message-flow.js`. "How JHarness is built" has none: the stations of a change are numbered, with arrows, instead of a button that marks one after the other (user, 2027-01-01) |
| The recording | `website/message-flow.json`: a list of strings and, by number, the steps that use them |
| The stand-in for the model | `scripts/website-flow/model.py` |
| Runs the scenarios in tmux | `scripts/website-flow/record.py` |
| The messages on the pipes | `scripts/website-flow/pipe-log.patch`, applied to a copy of the release's source that is built for this only |
| Logs, requests and screens to steps, and the first scenario into the page | `scripts/website-flow/build.py` |
| The figures, into the page and `docs/how-its-made.md` | `scripts/website-figures.py` |
| The check | `scripts/website-check.py`: a list of pages; `page_problems` keeps the main page's texts, the general rules run for each page |

**Why the first scenario stands in the HTML.** A visitor sees the diagram at once and without JavaScript, and nobody downloads 0.9 MB for a look. The website check compares it with the recording.

**Rows are one template.** The script clones a row that is in the page, so a row looks the same whether the script or `build.py` made it.

## What could go wrong

| Risk | Answer |
| --- | --- |
| The recording carries something private | Paths are replaced by a table; then a search for homes, the user's and the host's name, e-mail addresses, keys and tokens, in the script and again in CI (AC-06) |
| Recorded text runs as HTML | `textContent` only; no `innerHTML` in the scripts, which the check asks (AC-07) |
| The page claims something that isn't so in the next version | The page names the version and date of its recording, from the recording |
| The check goes soft on the main page while it learns to read others | Its cases stay as they are; new ones are added |
| A figure contradicts `docs/how-its-made.md` | One script writes both |
| Lanes too narrow on a phone | The lane names stay above, short; each step says "from to" in words |

## Checks

The website check and its cases, the recording's cases, ruff, the testing docs check, and a run through three browser engines at three widths in both themes. No change below `src/`, so no run of the whole suite.
