# Spec 160 — SpotBugs as a gate

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

Spec 107 (D-141) runs SpotBugs with FindSecBugs nightly as a report: `failOnError` is false, and about 350 findings sit in a job summary nobody acts on. This spec triages every finding on master (366 with `effort=Max`, `threshold=Medium`), fixes the real ones, writes the rest into a checked-in filter where each entry names the class, the methods or fields and the pattern with its reason, and turns the check into a gate on every pull request. Triage found two backtracking regular expressions on untrusted input (a project's requirements file and the model's reply) and, while testing the first, a line-splitting gap that let pip read an option line the check never saw.

## Roadmap items

- SpotBugs and FindSecBugs as a gate on every pull request: each finding fixed or excluded with its reason; the requirements check and the code-line check bounded (D-196, spec 160)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A new SpotBugs or FindSecBugs finding fails the pull request that adds it, so the findings are read | User, 2026-12-13 (348 findings nobody acts on) |
| — | A finding that isn't a bug is excluded where it is, with the reason next to it, so the next reader doesn't check it again | User, 2026-12-13 |
| — | A hostile project file or model reply can't hang or crash a host check | Constitution, Article III |

## Design

| Part | Choice |
| --- | --- |
| Filter | `config/spotbugs-exclude.xml`, next to `checkstyle.xml` and the dependency-check suppressions. One `<Match>` per class and pattern, naming the methods or fields (lambdas by `lambda$name$N`), with the pattern's reason above its group and a class reason where it differs. No package or project-wide pattern |
| Gate | `failOnError` true and `excludeFilterFile` in the root pom; `mvn -DskipTests package spotbugs:check` fails on any finding left |
| Where | A `spotbugs` job in `ci.yml` (Linux), parallel to the build jobs; the nightly job is removed. `scripts/spotbugs-summary.py` reports what's left (none, when green) |
| Fixes | Below. A behaviour change comes with a test; the security fixes have their regression tests written first and seen failing |

### Fixes

| Finding | Where | Fix | Test |
| --- | --- | --- | --- |
| `REDOS` (security) | `ProjectChecks.REQUIREMENT` | A name, 2,000 spaces and a stray character took minutes; a line of 4,000 specifiers threw `StackOverflowError`. Whitespace runs become one space before the comment and requirement patterns, the `--hash` words are taken off the end one by one, and the rest is refused above 1,024 characters | `MoreBuildToolsTest.requirementsCheckIsBoundedOnHostileLines` |
| Found while testing (security) | `ProjectChecks.requirementsError` | pip splits the file with Python's `str.splitlines`, which also ends a line at VT, FF, FS, GS, RS, NEL, LS and PS (and a lone CR). The check split only at `\n`, and the comment pattern's `.*` ran past VT and FF, so `requests # x<FF>-e ./evil` passed the check and pip read `-e ./evil`. Lines now end where pip's do | `MoreBuildToolsTest.requirementsLinesEndWhereThoseOfPipEnd` |
| `REDOS` | `JsBlocks.CODE_LINE` | Quadratic on a reply line of spaces (30,000 took about 25 s). Possessive blanks, none before `.*` | `JsBlocksTest.unrunIsLinearOnLongLines` |
| `IS2_INCONSISTENT_SYNC` (9) | `AgentLoop.checkpoints`, `Session.secrets`/`services`, `StatusState.profile`/`turn`, `TerminalPrompter.asking`/`claimed`, `BuildOperations.maxProcesses`, `LogTail.position` | `volatile`: each is read on another thread (the TUI's frame thread reads `profile`, the browser's thread `asking`) | Existing tests |
| `AT_STALE_THREAD_WRITE_OF_PRIMITIVE` (7) | `Tui.autoRun` (now an `AtomicInteger`: the browser resets it), `Tui.autoCapped`, `Tui.debug`, `Main.errColumns`, `Styler.numbered`, `TuiScreen.statusRows`, `BuildOperations.keepChars` | `volatile` or atomic | Existing tests |
| `SSD_DO_NOT_USE_INSTANCE_LOCK_ON_SHARED_STATIC_DATA` | `IsolateManager.memoryProtectionAvailable` | The once-per-process probe locked the instance, so two agents starting together could probe twice; it locks a static object | Existing tests |
| `URF_UNREAD_FIELD` | `SubagentRunner.Run.thread` | Removed: written, never read | Existing tests |
| `NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE` (5) | `PluginRunner`, `Session.open`, `StatusLine`, `JavaSearch.hidden`, `ProjectRules.add` | `getFileName()` was null-checked and then called again; it's read once | Existing tests |

### Triage

366 findings on master `7218134`. Fixed: 25 (23 gone; the two `REDOS` patterns fixed above are still reported by the pattern check and are excluded with the fix named). Excluded as not bugs: 341. Left: 0.

| Pattern | Found | Fixed | Excluded | Why excluded |
| --- | --- | --- | --- | --- |
| `NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE` | 77 | 5 | 72 | `getFileName()`/`getParent()` of a folder entry or an absolute file under a fixed folder: never a root |
| `EI_EXPOSE_REP`, `EI_EXPOSE_REP2` | 117 | 0 | 117 | Records and holders between JHarness's own classes, built from immutable lists and maps; isolates get only strings and JSON (Article VI) |
| `USO_UNSAFE_METHOD_SYNCHRONIZATION` | 20 | 0 | 20 | Internal classes locked only by their own methods |
| `VA_FORMAT_STRING_USES_NEWLINE` | 20 | 0 | 20 | Test kit text that is JavaScript, Git input or file content and needs `\n` on every platform |
| `UWF_UNWRITTEN_FIELD` | 12 | 0 | 12 | Test seams set by tests in the same package; null means the default |
| `COMMAND_INJECTION` | 11 | 0 | 11 | Typed argument lists through `ProcessRunner` and its bridge; no shell (Article IV) |
| `REDOS` | 10 | 2 | 10 | Measured linear on 200,000-character hostile inputs; the two that weren't are fixed |
| `IS2_INCONSISTENT_SYNC` | 9 | 9 | 0 | — |
| `AT_STALE_THREAD_WRITE_OF_PRIMITIVE` | 7 | 7 | 0 | — |
| `DLS_DEAD_LOCAL_STORE` | 7 | 0 | 7 | Unnamed variables (`var _`) that Error Prone's return-value checks want |
| `PATH_TRAVERSAL_IN` | 7 | 0 | 7 | Names checked against a fixed pattern first, or from the built-in model list |
| `UNENCRYPTED_SERVER_SOCKET`, `UNENCRYPTED_SOCKET` | 11 | 0 | 11 | Loopback and Unix sockets of the egress proxy, port forward and bridge; TLS is end to end through CONNECT; test servers |
| `USO_UNSAFE_OBJECT_SYNCHRONIZATION`, `…_ACCESSIBLE_OBJECT_…`, `…_STATIC_METHOD_…` | 11 | 0 | 11 | Private lock objects; `HttpClients`' process-wide setting |
| `DMI_HARDCODED_ABSOLUTE_FILENAME` | 6 | 0 | 6 | Platform paths (`/usr/bin/bwrap`, `/proc`); test paths |
| `DMI_RANDOM_USED_ONLY_ONCE` | 4 | 0 | 4 | `SecureRandom`; a static one would sit in the native image heap, which GraalVM refuses |
| `INFORMATION_EXPOSURE_THROUGH_AN_ERROR_MESSAGE` | 4 | 0 | 4 | Stack traces to the user's own terminal or private crash report |
| `OVERLY_PERMISSIVE_FILE_PERMISSION` | 4 | 0 | 4 | Agent, command, function and skill files, 0644 like project files; secrets stay 0600 |
| `POTENTIAL_XML_INJECTION` | 4 | 0 | 4 | Values escaped with `xml()` or fixed; one is a message, not XML |
| `ST_WRITE_TO_STATIC_FROM_INSTANCE_METHOD` | 4 | 0 | 4 | One TUI and one command per process |
| `UNSAFE_HASH_EQUALS` | 4 | 0 | 4 | SHA-256 of public content, no secret |
| `BC_VACUOUS_INSTANCEOF` | 3 | 0 | 3 | The reader is always a `TuiReader` today; the field is a `LineReader` and the checks stay right if that changes |
| `HARD_CODE_PASSWORD` | 2 | 0 | 2 | A test Git server's throwaway credentials |
| `NP_NULL_ON_SOME_PATH` | 2 | 0 | 2 | `reader` is final and set in the constructor; the null comes from an earlier `instanceof` test |
| `REC_CATCH_EXCEPTION` | 2 | 0 | 2 | Catches runtime exceptions on purpose |
| `SSD_…`, `URF_UNREAD_FIELD` | 2 | 2 | 0 | — |
| `NN_NAKED_NOTIFY`, `NP_BOOLEAN_RETURN_NULL`, `PREDICTABLE_RANDOM`, `RV_RETURN_VALUE_IGNORED_BAD_PRACTICE`, `ENV_USE_PROPERTY_INSTEAD_OF_ENV`, `MS_EXPOSE_REP` | 6 | 0 | 6 | A wake-up with the state set first; a three-way answer; back-off jitter; best-effort cleanup; the test kit's PATH; an unmodifiable map |

### Time

| Run | Where | Time |
| --- | --- | --- |
| `mvn -DskipTests package` | This machine (8 cores), warm | 96 s |
| `mvn -DskipTests package spotbugs:check` | Same | 140 s |
| Nightly `spotbugs` job (install and SpotBugs) | GitHub, 2026-12-13 | 2 min 17 s |
| CI `spotbugs` job (`package spotbugs:check`), this pull request | GitHub, 2026-12-13 | 2 min 35 s |
| A pull request's longest job (`build (linux-amd64) / JVM tests`) | GitHub, 2026-12-12 | 10 min 27 s |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every finding SpotBugs and FindSecBugs report on master is either fixed or named in `config/spotbugs-exclude.xml` by class, methods or fields and pattern, with a reason; no entry covers a package or a whole pattern. The triage table says which and why. |
| AC-02 | A requirements file line of runs of whitespace, long lists of specifiers or extras, or hundreds of hashes is checked in linear time without overflowing the stack; lines end where pip's end, so an option after a VT, FF, FS, GS, RS, NEL, LS, PS or lone CR is refused. Each has a regression test that failed before the fix. |
| AC-03 | `JsBlocks.unrun` checks a 200,000-character reply line in well under a second. |
| AC-04 | The races, the shared probe lock, the unread field and the double `getFileName` calls in the fixes table are fixed; the module tests pass. |
| AC-05 | `failOnError` is true; `mvn -DskipTests package spotbugs:check` passes on this branch and fails on a planted finding; a `spotbugs` job in `ci.yml` runs it on every pull request and push to master; the nightly job is gone. |
| AC-06 | D-196 records the gate, where it runs and its time; Q207, the roadmap, `CONTRIBUTING.md` and the summary script say so. |

## Out of scope

- Lowering the threshold to Low or adding sb-contrib (D-141 rejected it).
- SpotBugs on test classes.
- Rewriting the records with `List.copyOf` in compact constructors: the callers pass immutable values already, and copies would throw on the nulls some records hold.

## Dependencies and assumptions

- No new dependency; SpotBugs 4.10.5 and FindSecBugs 1.14.0 as in D-141.
- pip reads requirements files with `str.splitlines` (its `req_file.preprocess`).
