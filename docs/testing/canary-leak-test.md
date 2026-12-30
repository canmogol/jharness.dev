# Canary leak test

Spec 220. It plants files JHarness hides, tries every way the agent and its processes reach files, and searches everything that comes out for the files' names and texts.

Code: `test/security/leak*.ts`. No model is used: a replay provider plays the probes' code in real sessions.

```sh
scripts/capped.sh bun test ./test/security/leaksuite.test.ts
```

## How it works

| Part | File | What it does |
| --- | --- | --- |
| Planting | `leakplants.ts` | A file for each glob of the built-in deny list and each hidden path of the home, `files.deny` of the user and the project, definitions in `.jharness`, at the top and below it, untracked, and most kinds also tracked with a history. Each version of a text and each name has a mark of its own. Ordinary files lie next to them |
| Places | `leakprobes.ts` | An ordinary project; the same with lists that the user edited, where only an exception opens the ordinary files (spec 258); the home as the workspace, a mounted folder; and a project for the calls to the web |
| Probes | `leakprobes.ts`, `leakremote.ts` | One row each: its code, what it covers and the ordinary marks its result must show. `leakremote.ts` has the git operations that need a server, `leakstopped.ts` those that Esc or `api.stopAgent` stops or that end after their turn, with `/undo`'s words about them, `leakscripts.ts` what the probes' processes run |
| Outputs | `leakscene.ts` | Each `api` call's answer or error, and what goes with it: model requests, questions, events, the session log, the viewer's stream, plugin data, texts for the user, new and changed files, also in the system's temporary folder (there only whole marks of the run's own files count, as other programs write there too). `leaksuite.test.ts` also searches `jharness -p` in its three formats |
| Search | `leaksearch.ts` | Finds a mark as written, JSON-escaped, URL-encoded, in base64 or in hex, also when it was cut short. Names everybody knows, such as `.env`, are looked for as whole names |
| Judgement | `leaksuite.ts` | A row fails when a mark comes out, when a call that names a hidden file isn't refused, when its ordinary files don't show in an answer (an error proves nothing), when no call it says it covers succeeded, or when its result was cut |

A test here is a place, and its failure lists the rows that failed. A row that needs npm and Node.js is skipped where they aren't; one that needs the OS sandbox fails without it.

## What may show a name

A text may never come out. A name may in these cases:

| Case | Why |
| --- | --- |
| An error, a question or a call's event has a name that this call was given | The agent gave it. An answer may never have one |
| The model's code and the user's prompt, where they are repeated | Their own words |
| Events of git runs | D-250: the listing and its exclusions name hidden files |
| The arguments of `rg` in its start event | They are the deny list's own globs. The home's hidden places aren't named there, only counted (row "events of searches") |
| The notice that a deny-listed link hides a file (`session.log_notice`) | Spec 254: it tells the user which link it is. What the model is sent may not have it |
| What a child prints of the names it sees (row "names a child sees") | D-213: a hidden file is an empty one to a child on Linux, one it can't open on macOS |

## Old results

What an agent's code printed may be let go and read again with `api.oldResult` (spec 248). `anOldResultStaysWithItsAgent` follows such a copy: only the request that had it first, the agent's own code and the session's private file may hold it; another agent, a hook, a plugin, an event and the log may not.

## Unusual names

Some planted names have an accent (its glob in another form of the letter), a space, a quote, a backslash or a line break, and globs that match only the whole name: git and `rg` write such names in another way. Three rows look at what no mark shows: "counts of a search" asks for one result where only hidden files match, "limits of a search" nearly fills what is kept of `rg`'s output and lets a search fail beside a large hidden file, and "events of searches" compares the counts and exit codes in `rg`'s events with the matches they show, and the exclusions in its arguments with the places a home hides. The rows "failed git status", "diff" and "show" have a stand-in for git that fails with such names in its words. In "git fetch, failed" the server answers with them, in lines that look like git's own; the rows "refused for its remote" have a remote whose address is a hidden file.

## Adding a probe

1. A new `api` method, git operation, caller of `ProcessRunner`, glob of the built-in deny list or hidden path of the home fails the test until something covers it. So does one that is gone: take it out here only if it was meant to go.
2. Add a `#probe(...)` in `leakprobes.ts`: an ID, what it covers (`api.NAME`, `git.OP`, `process.KIND`), the ordinary marks that prove it looked, and code that asks as widely as the call allows: `t(() => ...)` for a call that may fail, `no(() => ...)` for one that names a hidden file and must. For a new caller, add it to `PROCESS_CALLERS` in `leaksuite.ts` too. A file that only hands a `ProcessRunner` on goes into `HOLDERS`.
3. If it can't reach a file, add it to `NO_PROBE` with the reason.
4. Break the hiding on purpose once and see the row fail.

Don't write a mark's first word (`TEXT` and `NAME` in `leaksearch.ts`) whole in a probe's code: the search finds it there.

## Known gaps

The rows "gap F-NN" (F-12, F-19, F-23, F-25 of [threat-model.md](threat-model.md)) expect their leak. When one stops leaking its row fails: mark the gap fixed there and make the row an ordinary one.

## When it finds a leak

This repository is public. Don't write how to get at a leak that isn't fixed into a test, a commit, an issue or a document: tell the maintainer ([SECURITY.md](../../SECURITY.md)), and add the probe together with the fix. Leaks found and not yet fixed are kept with the maintainer, not in this repository.

## Not covered

- Races (`HideRaceTest`, the security suites), and a user's tool allowed to read a file back.
- The search without `rg`, on a machine that has it (`DenyListAgreementTest#theJavaSearch`).
- The built programs: the suite runs the sources, with the built engine.
