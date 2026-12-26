# Canary leak test

Spec 220. It plants files JHarness hides, tries every way the agent and its processes reach files, and searches everything
that comes out for the files' names and texts.

Code: `jharness-testkit/src/main/java/dev/jharness/testkit/security/Leak*.java`. The JVM tests (`LeakSuiteTest`) and
`jharness-smoke --security` run the same rows. No model is used: a replay provider plays the probes' code.

```
mvn -B -ntp -pl jharness-testkit -am test -Dtest=LeakSuiteTest -Dsurefire.failIfNoSpecifiedTests=false
```

## How it works

| Part | Class | What it does |
| --- | --- | --- |
| Planting | `LeakPlants` | A file for each glob of the built-in deny list and each hidden path of the home, `files.deny` of the user and the project, definitions in `.jharness`, at the top and below it, untracked, and most kinds also tracked with a history. Each version of a text and each name has a mark of its own. Ordinary files lie next to them |
| Places | `LeakProbes` | An ordinary project, the home as the workspace, a mounted folder; and a project alone for the calls to the web |
| Probes | `LeakProbes`, `LeakRemote` | One row each: its code, what it covers and the ordinary marks its result must show. `LeakRemote` has the git operations that need a server, with what the server and its hooks say, a clone that can't write a file, pull requests of a remote that is a hidden folder, and every operation in a repository whose settings git can't read |
| Outputs | `LeakScene` | Each `api` call's answer or error, and what goes with it: model requests, questions, events, the session log, the viewer's stream, plugin data, texts for the user, new and changed files, also in the system's temporary folder (there only whole marks of the run's own files count, as other programs write there too). `LeakSuiteTest` also searches `jharness -p` in its three formats |
| Search | `LeakSearch` | Finds a mark as written, JSON-escaped, URL-encoded, in base64 or in hex, also when it was cut short. Names everybody knows, such as `.env`, are looked for as whole names |
| Judgement | `LeakSuite` | A row fails when a mark comes out, when a call that names a hidden file isn't refused, when its ordinary files don't show in an answer (an error proves nothing), when no call it says it covers succeeded, or when its result was cut |

## What may show a name

A text may never come out. A name may in these cases:

| Case | Why |
| --- | --- |
| An error, a question or a call's event has a name that this call was given | The agent gave it. An answer may never have one |
| The model's code and the user's prompt, where they are repeated | Their own words |
| Events of git runs | D-250: the listing and its exclusions name hidden files |
| The arguments of `rg` in its start event | They are the deny list's own globs |
| What a child prints of the names it sees (row "names a child sees") | D-213: a hidden file is an empty one to a child on Linux, one it can't open on macOS |

## Adding a probe

1. A new `api` method, git operation, caller of `ProcessRunner`, glob of the built-in deny list or hidden path of the home fails the test until something covers it. So does one that is gone: take it out here only if it was meant to go.
2. Add a `row(...)` in `LeakProbes`: an ID, what it covers (`api.NAME`, `git.OP`, `process.KIND`), the ordinary marks that prove it looked, and code that asks as widely as the call allows: `t(() => ...)` for a call that may fail, `no(() => ...)` for one that names a hidden file and must. For a new caller, add it to `LeakSuite.PROCESS_CALLERS` too.
3. If it can't reach a file, add it to `LeakSuite.NO_PROBE` with the reason.
4. Break the hiding on purpose once and see the row fail.

Don't write a mark's first word (`LeakSearch.TEXT`, `LeakSearch.NAME`) whole in a probe's code: the search finds it there.

## Known gaps

The rows "gap F-NN" (F-12, F-19, F-23, F-25, F-26 of [threat-model.md](threat-model.md)) expect their leak. When one
stops leaking its row fails: mark the gap fixed there and make the row an ordinary one.

## When it finds a leak

This repository is public. Don't write how to get at a leak that isn't fixed into a test, a commit, an issue or a document:
tell the maintainer ([SECURITY.md](../../SECURITY.md)), and add the probe together with the fix.
Leaks found and not yet fixed are kept with the maintainer, not in this repository.

## Not covered

- Races (`HideRaceTest`, `SecuritySuite`), and a user's tool allowed to read a file back.
- The search without `rg`, on a machine that has it (`DenyListAgreementTest#theJavaSearch`).
- The headless output in the native binary: the smoke binary has no command line.
