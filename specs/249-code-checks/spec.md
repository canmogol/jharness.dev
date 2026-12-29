# Spec 249 — Code checks for TypeScript

Status: Building · Phase: Bun · Created: 2026-12-29

## Summary

The move to Bun left the Java version's static checks behind. This spec brings back what they were for, with what Bun 1.5 has itself: no package is added. JHarness's behaviour doesn't change.

| Check | Now | After |
| --- | --- | --- |
| Likely bugs, promises nobody awaits | Only the types are checked | `bun lint` with type-aware rules, in CI, without a warning left |
| What only its owning module may do (processes, network, `eval`, the environment …) | Regular expressions over the source: 21 of 22 ways round them that were tried pass | Lint rules on the parsed code catch all 22; each module's permission is listed in one place |
| Unused code | Only unused locals | A script finds exports that nothing uses, and those that only tests use |
| Fields that the browser page reads | Not checked since 0.0.7 | Checked against `contracts/events` again |
| CodeQL | Runs on each pull request and weekly | The same |

## Roadmap items

- Code checks for TypeScript

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As a maintainer I'm told by CI when a change starts a process, opens a connection or reads the environment where it mustn't, however it is written | Articles III to V |
| — | As a maintainer I'm told of a promise nobody awaits, of dead code and of a page that reads a field no event has, before a review | D-218, D-204 |

## Design

- **Rules.** `bunfig.toml` holds them. Bun's default rules and the ones that need types are on; a rule that is off for all files has its reason beside it. For tests and `compare/` the rules about untyped values are off, as they take apart JSON on purpose. A single place that is right as it is gets a comment that disables the rule there, with the reason.
- **What a module may do.** Direct use of `Bun`, `process`, `globalThis`, `fetch`, `WebSocket`, `EventSource`, `eval`, `Function`, of the modules for processes, sockets, HTTP, threads, native calls and new contexts (with and without `node:`), of `import()` and of `.constructor` is refused in `src`. Harmless parts, such as `process.platform` or `Bun.file`, are allowed by name. The files that may do more are listed with what they may do. The architecture test keeps what a linter can't say: which folder imports which, and what the engine's worker and the local reviewer may load.
- **Unused exports.** A script of ours reads the parsed imports and exports of `src`, `test`, `compare` and `scripts`. What nothing uses fails CI; what only tests use fails unless a list names it with the reason.
- **The page.** Each `ev.FIELD` in the page's script is looked up in the contract for the event types of the `case` it stands under, and for all types elsewhere.
- **`bunfig.toml` in the repository.** Bun reads it from the folder it starts in. Built programs have that off. The tests that start `bun` in the repository must not change by it.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `bun lint` ends without an error or a warning on `src`, `test`, `compare` and `scripts`, and CI fails with one |
| AC-02 | A planted promise that nobody awaits, an `async` callback where none is awaited, an unused private field and an `await` of a plain value are each reported |
| AC-03 | Each of the 22 ways round the old architecture test is reported when it stands in a file of `src` that may not do it; a test plants them all, and fails when a rule or its list is loosened |
| AC-04 | Every permission of a file is needed: a test fails when a file on the list no longer does what the list allows |
| AC-05 | Every rule that is off, for all files or for one place, has a reason in words |
| AC-06 | An export that nothing uses fails CI; one that only tests use fails unless it is listed with a reason; planted ones of both kinds are found, also through `export *`, a renamed import and `import()` |
| AC-07 | The page reads only fields that the contract has for the event type it handles; a planted wrong field and a planted wrong type are found |
| AC-08 | The built programs behave as before: no test of behaviour changes, and the programs' benchmarks stay within their limits |
| AC-09 | The checks together take less than a minute on CI, and one command runs them locally |

## Out of scope

- **A formatter.** `bun fmt` would open every one-line function: 594 files change and the code gets 42 % longer. Whether to have one is the user's choice, asked on 2026-12-29.
- Coverage floors, fuzzing and mutation tests: "Test strength" in the roadmap.
- The Java alerts that are still open in CodeQL: their files are gone from `master`.
- Following an event through the page's functions that take it whole: as in the Java version, only fields that no event has are found there.
