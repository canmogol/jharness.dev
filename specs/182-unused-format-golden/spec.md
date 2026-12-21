# Spec 182 — Unused code, a formatter gate, golden tests

Status: Done · Phase: After v0.1 · Created: 2026-12-20

## Summary

Three checks from the verification-layers plan (specs 180 to 183). An unused-code check reads the compiled classes of every Maven module and fails CI on a class, method, constructor or field that nothing uses, unless a small reviewed allowlist names it with its reason; what is used only by tests is reported, not gated. One Java formatter, palantir-java-format through Spotless, formats the main and test sources once, in a commit of its own, and CI checks it (`spotless:check`, never a rewrite). Golden tests compare the JSON event stream of fixed scripted runs, and the TUI's screen in fixed states, with checked-in files, normalised so that every run gives the same bytes; one documented flag rewrites them on purpose.

## Roadmap items

- An unused-code check, a formatter gate, and golden tests for the event stream and TUI frames (D-218, spec 182)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Code whose last caller was removed is found in the pull request that removed it, not months later | User, 2026-12-14 |
| — | Every Java file has one layout, so a diff shows what changed and no review is about style | User, 2026-12-14 |
| — | A change to what the host logs, or to what the terminal shows, is seen as a diff of a golden file, and an intended one is one command to accept | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Unused-code tool | `scripts/UnusedCode.java`, a JDK-only program (`java.lang.classfile`, Java 25) run as a source file. It reads `MODULE/target/classes` and `target/test-classes` of every module the root pom names, and library supertypes from each module's class path file (`target/unused-code-classpath.txt`, written by `maven-dependency-plugin:build-classpath` in the same Maven run) |
| A use | A reference from another class's code, descriptors, signatures or annotations; a call through a supertype or subtype (both ways); an override of a JDK or library method; a bridge method's target; from main code only, a class named in a resource or a string constant (the class, not its members), the class, fields, methods and constructors a Native Image file lists (`allDeclaredMethods` keeps no method), a pom's `<mainClass>`; a method looked up by a name string on a class the same class loads; any member with a runtime annotation; a class with a non-JDK runtime annotation (picocli, Native Image substitutions) keeps the class and its constructors; `main` |
| Not reported | Synthetic and bridge members, anonymous and local classes, enum constants, `values`/`valueOf`, record components and canonical constructors, no-arg and private constructors, `static final` constants (javac copies them into their readers), serialization hooks. Private members are Error Prone's (`UnusedMethod`, `UnusedVariable`, on in every compile) |
| Gate | A finding with no use at all fails unless `config/unused-code-allowlist.txt` lists it (`KEY  # reason`, the reason required); a listed one that is no longer found fails too. A member used only by tests is reported in the job summary and by `--list`, not gated: package-private test hooks are a design choice here (129 on 2026-12-20) |
| Existing findings | 41 removed (dead accessors, overloads and constructors left by earlier specs; constructor chains removed to the end). Two listed: the base forms of `HostSockets.covered` and `.visible`, whose Javadoc the spec 197 overloads build on, left in the sandbox code |
| Formatter | Spotless (`spotless-maven-plugin` 3.12.0) with palantir-java-format 2.103.0, style `PALANTIR` (4 spaces, 120 columns, imports in one sorted block), Javadoc left as written. Includes `src/main/java`, `src/test/java` of every module and `scripts/*.java`; not `spike/` (thrown away) |
| Formatter gate | CI runs `com.diffplug.spotless:spotless-maven-plugin:check`; nothing in CI rewrites a file. `mvn com.diffplug.spotless:spotless-maven-plugin:apply` formats. Not bound to a lifecycle phase, so local and native builds don't pay for it |
| Format commit | The whole codebase formatted once, in its own commit, last before the pull request; its hash goes in `.git-blame-ignore-revs`. One string literal is split by hand first (Checkstyle's 210-column limit) |
| Golden helper | `dev.jharness.testing.Golden` in `jharness-events`' test jar: `check(dir, name, text)` compares with `dir/name` or, with `-Djharness.golden.update=true`, writes it; a missing file fails naming the flag. `events(lines, paths)` normalises a session log as the host stamps it: `id`, `ts` and `session` become `<id>`, `<ts>`, `<session>`; the run's folders (and their real paths) become placeholders; durations, process ids and ports (`*Ms`, `*Millis`, `pid`, `port` and the differential test's other names, never limits) become `<name>`; session ids and ISO times inside strings too. Everything else stays, the envelope's `agent`, `turn`, `source`, `type` and `level` included |
| Event goldens | `EventStreamGoldenTest` (testkit): three scripted runs with `ReplayProvider` replies (no network): a file copy with a todo list, a JS error, an answer with no code. Each log is checked against the event contract, then compared with `golden-events/NAME.jsonl`. What differs by platform is left out: `sandbox.os` (bubblewrap or Seatbelt) and `contextTokens` (the system prompt names the OS), found on the Mac |
| TUI goldens | `TuiFramesGoldenTest` (cli): one session on an 80×40 xterm (`ExternalTerminal` with the line discipline's CR LF, played onto `Vt`), with replies from `ReplayProvider`; frames when ready, while asking to write a file, after the turn and after `/help`, each taken once the screen showed its text and then didn't change for 500 ms; `frames/NAME.txt`. Ctrl-L clears the screen before the turn and before `/help`, so a frame holds its own state. A frame is the screen's logical lines (`Vt` joins rows autowrap split, and shows the DEC line-drawing set as box characters), normalised like the events (folders, the session's folder and id, `working Ns`), with each run of blank rows as one: a temporary folder's long path wraps differently on macOS and Linux, and this keeps it from moving the rest. The workspace folder is named `ws` on every machine |
| Docs | `docs/testing/golden-tests.md` (golden tests and how to update them), `docs/testing/static-analysis.md` (the unused-code check and the formatter), rows in `docs/testing/README.md`, `CONTRIBUTING.md` (format before pushing) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `java scripts/UnusedCode.java` after `mvn -DskipTests package` names every unused class, method, constructor and field of the main code in the cases of `scripts/UnusedCodeTest.java` (dispatch both ways, bridges, overrides of JDK methods, reflection by resource and by name, recursion, test-only use) and nothing those cases mark as used. |
| AC-02 | CI fails on an unused finding the allowlist doesn't name, on a listed entry no longer found and on an entry without a reason; members used only by tests are listed in the job summary. On this branch it passes with two listed entries. |
| AC-03 | Every Java file under the modules' `src/main/java`, `src/test/java` and `scripts/` is formatted by palantir-java-format; CI's `spotless:check` fails on a file that isn't; nothing in CI rewrites files. The formatting is one commit, listed in `.git-blame-ignore-revs`; the build, Checkstyle and the tests pass after it. |
| AC-04 | Three scripted runs' event streams equal their golden files; the TUI's four frames equal theirs; running each test twice, and on Linux and macOS, gives the same text. A changed golden fails with the file's name and the update flag; `-Djharness.golden.update=true` rewrites the files. |
| AC-05 | The golden normaliser replaces the envelope's id, time and session, the run's folders and their real paths, durations, process ids, ports, session ids and ISO times, and keeps limits and every other field (`GoldenTest`). |
| AC-06 | `docs/testing/golden-tests.md`, `docs/testing/static-analysis.md`, `docs/testing/README.md`, `CONTRIBUTING.md`, D-218, Q229 and the roadmap say so; the lint job's testing docs check passes. |

## Out of scope

- Gating code used only by tests (reported; a later spec may move hooks or gate them).
- Whole-program reachability from entry points: the check finds code nothing refers to, so a chain of dead code goes one link per run.
- Formatting Javadoc, Markdown, JSON, JavaScript or `spike/`.
- Golden tests of the browser viewer (spec 170's `SessionLogGoldenTest` covers old logs there) and of colors in TUI frames.
- A pre-commit hook.

## Dependencies and assumptions

- New build plugins only: Spotless and palantir-java-format (and their dependencies) run in Maven, are pinned in `.mvn/checksums/checksums.sha256` and never reach the binary, so Native Image (Article IX) doesn't apply; they run on Linux and macOS (the JDK and Maven only).
- The unused-code check needs Java 24 or later for `java.lang.classfile`; CI and the project use 25.
