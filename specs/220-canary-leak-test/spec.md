# Spec 220 — Canary leak test

Status: In progress · Phase: After 0.0.4 · Created: 2026-12-24

## Summary

Hidden files leaked several times through paths nobody had thought of (specs 212 to 217, 222, 230). This suite plants secret files of every kind JHarness hides, runs every way the agent and its processes can reach files, and searches everything that comes out. A new `api` method, git operation or kind of process without a row in it fails the build. It is the first step of the file-hiding redesign: the redesign must keep it green.

## Roadmap items

- A canary leak test: plant secret files the deny list and the home rules hide, run every api call, child process and git operation against them, and search all output, events and logs for their names and contents

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My hidden files stay hidden, also in features added later | User, 2026-12-21 (assessment proposal 3) |

## Design

| Piece | What it does |
| --- | --- |
| The secrets | One file of each kind: the default deny list, the user's and the project's `files.deny` (plain names, folders, globs), the home's credential files and `~/.jharness`, in the workspace's top and below it, tracked by git with history and untracked. Each has a text and a name of its own that occur nowhere else |
| Where the workspace is | An ordinary project; the home itself; a project with a mount that holds hidden files |
| The probes | Every method of `api`, every operation of `api.git`, `@` mentions, and every kind of child process: a tool, a background tool, an MCP server, a language server, a hook's and a check's runs. A probe asks as widely as it can (the folder, no filter), and by name |
| Proof that a probe ran | An ordinary file next to each secret must show up where the probe would show it; a probe that shows nothing fails |
| What is searched | Every model request, results and errors, the questions put to the user, events, the session log, the headless output (text and JSON), the browser viewer's stream, plugin data, and files the run left in the workspace and temp folders |
| Contents | Never anywhere, as written, JSON-escaped, URL-encoded, in base64 or in hex |
| Names | Never in what the model gets, unless the agent's own call named the file. In events only where D-250 allows it |
| Nothing is left out | The rows are checked against the real lists of `api` methods, git operations and process kinds |
| Known gaps | A gap the threat model lists (F-12, F-19, F-23, F-25, F-26) has a row that expects the leak and names the gap. When the leak stops, the row fails, so the list stays true |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Each kind of hidden file is planted, tracked and untracked, for the three places of the workspace |
| AC-02 | Every `api` method, git operation and process kind has a probe or a written reason why it can't reach a file; adding one without a row fails the test |
| AC-03 | Each probe proves that it ran by the ordinary file next to the secret |
| AC-04 | All outputs the design lists are searched, in each encoding; a planted leak in each output is found (the suite's own test) |
| AC-05 | No secret's text is found anywhere, and no name where it may not be, but for the listed gaps |
| AC-06 | A gap's row fails when the gap is closed, or isn't in the threat model |
| AC-07 | It runs in the `JVM tests` and on the native binary (`jharness-smoke --security`) on every target, and adds at most 2 minutes to either |
| AC-08 | `docs/testing/` describes it: its row in the README, how to add a probe |

## What a found leak means

A leak the suite finds that isn't in the threat model is fixed in this spec when the fix is small, with the probe as its regression test. A larger one goes to the redesign. Until it is fixed, public files say only that there is one, not how.

## Out of scope

- The redesign itself.
- Attacks by races and hostile file systems (`SecuritySuite`, `HideRaceTest`), and a user's tool that is allowed to read a file back.

## Dependencies and assumptions

- No new dependency. Builds on specs 018 (its `World`), 177, 212, 213, 216, 217, 222 and 230.
