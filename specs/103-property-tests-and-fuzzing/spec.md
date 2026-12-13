# Spec 103 — Property tests, fuzzing, mutation testing and coverage

Status: Draft · Phase: After v0.1 · Created: 2026-12-07

## Summary

The tests checked the cases someone thought of. Now:
- property tests (jqwik) check rules that must hold for any input, on thousands of generated ones;
- fuzz tests (Jazzer) feed the parsers of files a user or a project writes, keep the inputs that matter, and replay them in every build;
- a nightly workflow fuzzes for longer and runs mutation testing (PIT) on the modules that hold the security rules;
- CI reports test coverage (JaCoCo);
- four gaps from a review of coding rules become checks: deterministic tests, named threads, the environment read in one place, and an agent that a slow terminal can't stall, with Esc stopping what the turn waits on.

The first property run found a bug, and the new tests found two more:
- the agent stalled when the terminal stopped reading, because events print on the agent's thread;
- a process stopped by Esc left no `process.completed` in the log.

The property bug: A size of `8589934592GB` or more overflowed to a negative number of bytes, so the check that the heap stays below the isolate's memory passed, and GraalJS got a limit nobody meant.

The second of four testing specs.

## Roadmap items

- Property tests and fuzzing for the parsers and policies, nightly fuzzing and mutation testing, coverage in CI, and checks for the environment, thread names, test timing, slow terminals and cancellation (D-136, spec 103)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Inputs nobody thought of are tried for me, and I can see how much of the code the tests reach | User, 2026-12-07 ("Let's focus on more testing"; "I want all four specs") |
| — | The rules that matter are checks, not a page of prose; the agent never waits on my terminal, and Esc stops what the turn waits on | User, 2026-12-07 ("Add the four gaps to spec 103, and the two architecture rules to this spec too") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Property tests, run in every build: <ul><li>`Workspace.resolve` lands in the workspace or refuses, for paths built from `..`, `.`, empty segments, links in and out, a dangling link, absolute paths and other spellings;</li><li>`FilePolicy` never reads or writes a denied file (compared as files, so other spellings that reach the same file on macOS count), never writes in `.jharness/`, never deletes the workspace or `.git`;</li><li>`Range.contains` agrees with a reference, IPv4 and IPv6, and `Range.parse` reads what an address prints;</li><li>`TerminalSafe` leaves no control or bidi character, and `escapeJson` keeps the value;</li><li>a size or duration means exactly what it says or is refused;</li><li>a value for a string field of a shipped tool reaches the command line only if it matches the field's pattern, and no argument holds a newline or NUL.</li></ul> |
| AC-02 | Fuzz tests for `Settings.parse`, `RulesFile.parse`, `ToolDefinition.parse` (both sources) and `JsBlocks`. Each may only refuse with its own exception. Each has seed inputs in `src/test/resources/…/<Test>Inputs/`, replayed by `mvn test` on every target. |
| AC-03 | `nightly.yml` runs once a night and by hand. A fuzz job per target fuzzes for 5 minutes and uploads what it finds. A mutation job runs PIT on `jharness-security`, `jharness-net` and part of `jharness-process` (definitions, arguments, sandbox arguments), and writes the score per module to the job summary. A module's `mutation.threshold` is its measured score; a lower score fails the job. |
| AC-04 | The linux-amd64 CI job measures coverage (`-Pcoverage`), writes line and branch coverage per module to the job summary, and uploads the report. Coverage is not a gate. |
| AC-05 | Everything these tests find is fixed with a regression test that failed first. The first is the size overflow: `Units` refuses a size whose bytes don't fit in a `long`, and the settings name the key. |
| AC-06 | D-136, Q147, the roadmap and `CONTRIBUTING.md` (how to run the property tests, fuzzing and mutation testing locally, and the conventions below) say so. |
| AC-07 | **Environment in one place.** `ArchitectureTest` refuses `System.getenv` (call or method reference) in product code outside `dev.jharness.config.Environment`, so every variable JHarness depends on is found there. The 8 reads in `Main`, `Tui`, `Session`, `Executables` and `ModelProviders` go through it. |
| AC-08 | **Named threads.** `ArchitectureTest` refuses a thread or executor started without a name: `new Thread(r)` with no name, `Thread.ofVirtual().start`, `Thread.ofPlatform().start`, `Thread.startVirtualThread`, and `Executors.new…()` without a thread factory. The 11 such places in product code get names, and the 4 `new Thread(r, "name")` move to the builder (`jharness-<what>`), so a thread dump says what each thread is. |
| AC-09 | **Deterministic tests.** Tests that wait for something poll a condition with a deadline (`Await.until` in `jharness-testkit`) instead of sleeping a guessed time; tests that need time to pass use an injected `Clock` or a short real timeout they measure. `ArchitectureTest` refuses `Thread.sleep` in test sources outside a short allowed list, each with its reason. Today: 50 calls in 31 files. |
| AC-10 | **Slow terminals and Esc.** Tests prove that:<ul><li>a terminal that stops reading (a paused SSH session, a stopped tmux client, a full pipe) doesn't stall the agent: everything written to the terminal goes through a buffer that one `jharness-terminal` thread writes out in order; past 8 MiB, whole writes are dropped and one notice says how much, pointing to `jharness log`;</li><li>Esc stops a process the block waits on, with its children, within 5 s, and logs `process.completed` with `cancelled: true` and its output; Esc stops a foreground subagent; background processes and subagents keep running by design and stop when the session closes.</li></ul> |

## Out of scope

- Fuzzing the web viewer's HTTP handling and the egress proxy's request parsing as a whole; their parsing isn't a function of its own yet. Spec D (splitting `Tui`) and later work may make it one.
- A coverage or mutation gate on pull requests: both are reports there; only the nightly job compares mutation scores.
- Other items from the rules review (sealed event types, `Optional` instead of `null`, value types for ids, nesting limits): they don't fit the design or cost more than they give.

## Dependencies and assumptions

- jqwik 1.10.2 and Jazzer 0.30.0 are test dependencies (note, 2026-12-12: spec 157 and D-193 replaced jqwik with plain JUnit tests over a seeded helper; the text here is kept as written); PIT 1.30.2 and JaCoCo 0.8.16 are build plugins under profiles. None of them is in the binary, so Native Image (Article IX) doesn't apply.
- Jazzer's replay mode runs on linux-amd64, linux-aarch64 and macos-aarch64; fuzzing runs nightly on linux-amd64.

## Open questions

None.
