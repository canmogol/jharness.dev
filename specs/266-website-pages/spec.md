# Spec 266 — Two more pages on jharness.dev

Status: Done · Phase: Bun · Created: 2027-01-01

## Summary

jharness.dev is one page today. Two more come beside it, in its design: **JHarness message flow** shows every message between the user, JHarness, two agents and the model, recorded with 0.0.8; **How JHarness is built** shows who makes JHarness, with which checks and rules. Both existed as private pages; the user wants them on the website (D-319).

| | `/message-flow` | `/how-its-built` |
| --- | --- | --- |
| Question it answers | What is sent to whom when a subagent runs my tests? | Who writes this, and what keeps it honest? |
| Content | A diagram of the messages, step by step, in eleven scenarios; the pipes to the locked processes; the size of each request; who knows what | The way of a change; who does what; the places it runs; the checks; the rules; how JHarness itself works, in short |
| Facts from | A recording made by `scripts/website-flow/` | The repository's documents; the figures from `scripts/website-figures.py` |
| For more | The user guide | `docs/how-its-made.md` |

## Roadmap items

- Two more pages on jharness.dev: "JHarness message flow", recorded with 0.0.8, and "How JHarness is built", in the website's design with color in the diagrams (user, 2027-01-01; D-319, spec 266)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a visitor I want to see what JHarness sends to the model and what it asks me, so that I can judge it before I install it | D-319 |
| — | As a visitor I want to know how a program written mostly by an AI is checked | D-319 |

## Design

**Addresses.** `message-flow.html` and `how-its-built.html`; the host serves them without the ending. Header and footer are the main page's; the header's links lead to the main page's sections. The footer of every page names both pages. On the main page "How a step runs" links to the message flow.

**Colors.** Page and text stay black and white. In the diagrams five meanings have one color each, the same on both pages, as variables in one place (`pages.css`). A name or the place in the diagram always says it too.

| Meaning | Message flow | How it is built |
| --- | --- | --- |
| A person | You | The maintainer |
| The agent in charge | Main agent | The lead |
| An agent it starts | Subagent | Builders, reviewers, testers |
| The model | Model | The model's API |
| A program, no model (gray) | JHarness, Maven | GitHub, the checks, the machines |

**The recording.**

- `message-flow.json` (under 1 MB) loads when a visitor opens a step or picks another scenario, not with the page. The page says so while it loads, and when it fails it offers to try again.
- The first scenario's steps and the pipes' stand in the HTML, with a sentence each, written there by the script that writes the recording. So the diagram is there at once, and without JavaScript too.
- The model is a stand-in at 127.0.0.1 with scripted replies; everything else is real: JHarness, Maven, the screens, the log. The page says that.
- The folders of the machine that recorded are shown as `/home/you/…`. The page says that too.
- The script refuses to write a recording that holds another home folder, a user's or a machine's name, an e-mail address, a key or a token.

**Limits.** The website's other files keep their budget of 150 KB without fonts for what a visit of one page loads: each page is measured with its own files. A new page has at most 150 KB without the recording and 480 KB with the fonts, as its first scenario stands in it; the recording at most 1 MB (it has 0.9, and 0.1 compressed).

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Both pages exist at their addresses with their exact titles, a description, a canonical address and preview tags; `sitemap.xml` lists all three pages |
| AC-02 | Header, footer and the theme switch are the main page's on every page; the footer links to both pages and "Built with Claude" to the README's section; "How a step runs" links to the message flow |
| AC-03 | The website check's general rules hold for every page: nothing from another host, CSP with matching hashes, no inline style or handler, existing files, anchors also across pages, one `h1`, sizes |
| AC-04 | The recording loads only on the message flow page and only once it is needed; loading and failing are said in words; without JavaScript the first scenario, the pipes and all texts can be read |
| AC-05 | The recording is made with the 0.0.8 release program by scripts in the repository that anybody with Linux, tmux and Maven can run; each request is rebuilt and compared with the length that was sent |
| AC-06 | No path, name, host, address, key or token of the machine that recorded is in any file of the website: the recording script refuses it, and so does the website check |
| AC-07 | What the recording shows reaches the page as text only; a step whose text is HTML shows that text |
| AC-08 | The figures on "How JHarness is built" and in `docs/how-its-made.md` come from the same script, with their date, and agree |
| AC-09 | "How JHarness is built" names no price, spending limit, account or machine of ours, and no model's version |
| AC-10 | Colors: five meanings, the same on both pages; text has a contrast of 4.5:1 and lines and shapes 3:1, in light and dark; no meaning by color alone |
| AC-11 | At 360 px neither page scrolls sideways; everything works by keyboard; with reduced motion nothing moves by itself |
| AC-12 | Chromium, Firefox and WebKit show both pages without an error in the console, in light and dark, at 360, 768 and 1280 px |

## Edge cases

- The visitor comes with `/message-flow#background`: that scenario is opened, so the recording loads at once. An unknown name shows the first one.
- The recording can't be loaded: the first scenario's steps stay readable.
- A blocked clipboard: Copy says so.

## Out of scope

- The main page's design and texts, but for the links.
- Publishing: the files go to the host as until now.
- Recording in CI: it needs Maven, a terminal and some minutes.
- The colors of the terminal in the recorded screens: they are shown as plain text.
