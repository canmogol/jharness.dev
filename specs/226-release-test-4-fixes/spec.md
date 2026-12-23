# Spec 226 — Release test 4 fixes

Status: Done · Phase: Before 0.0.4 · Created: 2026-12-23

## Summary

The 0.0.4 release test ran on several machines. This spec fixes eight of its findings: F-A05 to F-A09, and F-L08, F-L11 and F-L13 (F-L05 and F-L12 are F-A06 and F-A08 seen on another machine). The language servers' findings and those on git and file safety have specs of their own. Stop in the browser dropped queued messages that Esc sends. With the home folder as the workspace, `~/.jharness` was read a second time as the project's. A notice printed while a reply streams cut the reply's line or moved its start to the end. `--offline` with a cloud model said "Check the server". Start-up notices broke inside words, and one about an old bubblewrap never showed. A refused API key was retried as a network failure. A headless denial said the user had denied it.

## Roadmap items

- Release test 4's findings outside the language servers, git and file safety: Stop in the browser sends the queued messages as Esc does; the user's own `~/.jharness` never counts as the project's, for every kind of file in it; a notice printed while a reply streams leaves the reply whole and in order; `--offline` says that offline mode refused the model and what it allows; start-up notices wrap at words, and the one about an old bubblewrap shows; a refused API key is said at once, without retries; a headless denial says no one could answer (spec 226)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user who presses Stop in the browser has their queued message sent next, as with Esc | Release test 4, F-A05 |
| — | A user working in their home folder keeps their tools, and isn't asked about them as a project's | F-A06 |
| — | A user who types a command, or sends a message from the browser, while a reply streams reads the reply whole | F-A07 |
| — | A user who starts offline with a cloud model learns that offline mode refused it, and what it allows | F-A08 |
| — | A user can copy a command from a start-up notice | F-A09 |
| — | A user with a wrong API key is told so at once | F-L08 |
| — | A user with an old bubblewrap learns at start what it leaves open | F-L11 |
| — | A user of `-p` isn't told they denied something no one asked them | F-L13 |

## Design

| Part | Choice |
| --- | --- |
| F-A05 | `BrowserControl.stop` no longer clears the queue; the worker sends it next, as after Esc. The answer to the page says a queued message goes next. The page's other buttons lose nothing: Stop all ends subagents or processes only, and Clear, Undo and Compact are refused during a turn, the only time a queue exists. A second stop, from the page or with Esc, within one second of the queued message's turn starting is taken for the first one's double: it stops nothing and says so. A stop is for the turn that runs when it is asked for: if that one ends by itself first, the queued message's turn runs |
| F-A06: which folder | `ProjectFolder.isUsers(home, workspace, kind)`: the workspace's `.jharness`, or its `kind` inside, is the same file as the user's, compared by file identity, so links and other spellings count. A path that can't be compared stays the project's |
| F-A06: reading | Then the project has none of that kind: tools, settings, network rules, agents, skills, functions, hooks, commands and plugins. The user's copy is read as in any other folder, with the user's checks. Nothing else about trust changes |
| F-A06: saving | A save or delete with scope `project` there is one with scope `user`, and its question names `~/.jharness/…`, since the file counts in every project. When the workspace's folder is a link, the save is refused, as before; a plain `/mount` then lasts the session, and says why |
| F-A06: network questions | "Always" is offered "for every project" in the home folder, in the terminal and the browser. A rule is never written through a link in the project's folder: the question offers "always for this session" there, and a notice says the rule wasn't saved |
| F-A06: after the yes | The scope the question names goes with the answer to the save; it is never worked out again or widened. The files are checked again, as they may have changed while the question waited. If the save can't keep to that scope, a mount or a network rule lasts the session and says why, and a save or delete of an agent, skill, function or command is refused. A mount is also refused when its path leads to another folder than the one named |
| F-A06: `/network … --project` | Refused when the project's `.jharness` or its `network.rules` is a link, to add and to remove. Links in the user's own folder still work: they are the user's choice |
| F-A07 | An event published on another thread than the one the reply streams on no longer ends the reply's line or its thinking text. The notice prints as a line of its own above; the reply's unfinished line waits for its end |
| F-A08 | The provider knows the session is offline; a request the egress proxy refused then fails with reason `offline`, in words that name what offline mode allows, with a hint of its own for the terminal and for `-p`. For that answer to arrive every time, the proxy reads what is left of a refused request's body before it closes, for at most 2 s and 16 MiB |
| F-A09 | The start-up notices go through `CommandWrap`, as slash commands' output does; the banner and the log's path print as before, so a long path keeps its row |
| F-L08 | The JDK's client, once it holds the proxy's credentials, throws on a 401 without `WWW-Authenticate` instead of returning it. The provider takes that exception as the HTTP 401 it is: not retried, `refused the API key (HTTP 401)`. A 403, and a 401 with the header, already came back as answers |
| F-L11 | The notice is published while the session opens, before the screen listens. The session keeps such notices until the terminal, or `-p` on stderr, takes them; the terminal takes them and starts listening in one step. What comes between that step and the clearing of the screen is kept and shown under the banner |
| F-L13 | `Prompter.none()` answers `NOBODY`, denied with "no one could answer, as this run has no prompt" and what allows it. "denied by the user" stays for a user's no |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Stop in the browser ends the turn and the queued message goes next, whichever side queued it; a second stop right after doesn't stop that message's turn, nor does one that comes as the stopped turn ends by itself; a later one does (failed first) |
| AC-02 | With the home folder as the workspace, named directly, through a link or with `..`, `tools check` exits 0, no question about project tools comes, and every shipped tool loads as the user's (failed first) |
| AC-03 | There, agents, skills, functions, hooks, commands, plugins, settings and network rules load once, as the user's (failed first) |
| AC-04 | A real project's files stay the project's: an untrusted one's load nothing, a trusted one's tools keep the project's limits, and a link in the project to the user's folder gives the project nothing and is never written through, by a save, a mount, `/network … --project` or an "always" answer to a network question |
| AC-05 | With a reply mid-line, an event from another thread prints on its own line, and the reply's text comes out whole and in order; the same for thinking text (failed first) |
| AC-06 | `--offline` with a cloud model names offline mode and what it allows, in the terminal and with `-p`; the exit code stays 1; the proxy's refusal arrives in 300 of 300 runs over http and https, and a client that trickles or never stops sending is cut off (failed first) |
| AC-07 | Start-up notices wrap at words at 80 and 120 columns (failed first) |
| AC-08 | The guide says so where it changes |
| AC-09 | A 401 or 403, with or without `WWW-Authenticate`, from an Anthropic or an OpenAI-compatible server is one request and says the API key was refused (failed first) |
| AC-10 | A notice published while the session opens shows once in the terminal, and on stderr with `-p`; one published as the screen takes over is neither lost, wiped nor shown twice (failed first) |
| AC-11 | With no one to ask, a denial's reason says no one could answer, not that the user denied it (failed first) |
| AC-12 | A yes is carried out in the scope its question named or a narrower one, never a wider one, when the files change while it waits; when it wasn't saved, or was saved in a file that doesn't load, the notice says which (failed first) |

## Proposed decision (D-260, Q271)

Not in `product/decisions.md` until the user confirms it.

| Question | Proposal | Why |
| --- | --- | --- |
| Q271: With the home folder as the workspace, whose is `~/.jharness`? | The user's, for every kind. The project has none, and a save for the project there is a save for the user, named so in the question | The same file read twice got the project's limits, which turned the user's own tools off. A file there counts in every project, so the question must say so |

## Out of scope

- F-A01 to F-A04, F-L03, F-L06 and F-L07, the language servers; F-L01, F-L02, F-L04, F-L09 and F-L10, git and file safety.
- Where an "always" answer to a network question in the home folder is saved: still `~/.jharness/network.rules`; the question now says it counts in every project.
- The proxy's other answers that come before a request's body is read (a 400, a 411, a 502): a client can still lose one and see a broken connection.
- The words for a cloud model refused by a `deny` rule without `--offline`.

## Dependencies and assumptions

- No new dependency.
