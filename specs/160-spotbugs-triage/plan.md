# Plan 160 — SpotBugs as a gate

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Run SpotBugs as the nightly did, without `mvn install`: `mvn -B -ntp -DskipTests package spotbugs:spotbugs` (the reactor resolves the modules from `target/`). List every finding by pattern, module, class, method or field and source line.
- Check each group by reading the code. Time each flagged regular expression on hostile inputs (runs of spaces, long repeats, 2,000 to 200,000 characters).
- Security bugs: the regression test first, seen failing on master's code, then the fix.
- Concurrency findings: `volatile` (or an atomic where a field is incremented) for fields read on another thread; no lock changes in the TUI prompter, whose locking spec 154 settled.
- The filter is written from the triaged list: one `<Match>` per class and pattern, with the members and a reason; checked by running `spotbugs:check` (0 left) and by a planted finding (fails).
- Gate: `failOnError` true; a `spotbugs` job in `ci.yml` on the shared `host-setup` (Maven only); the nightly job goes.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency; the filter is build configuration | Yes |
| II Host owns side effects | No new side effect; the requirements check refuses more | Yes |
| III Untrusted | A hostile requirements file or model reply no longer hangs or crashes a check; an option pip reads after a VT or FF is refused | Yes |
| IV No shell | `COMMAND_INJECTION` findings checked: typed argument lists only | Yes |
| V Proxy | Socket findings checked: loopback and Unix sockets of the proxy; no new socket | Yes |
| VI Strings | `EI_EXPOSE_REP` excluded because isolates get only strings and JSON | Yes |
| VII Safe by default | No limit removed; a 1,024-character cap per requirement added | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No library; `SecureRandom` stays per call (a static one can't be in the image heap) | Yes |
| X Tested | Regression tests written first for the two security bugs and the code-line check; a planted finding fails the gate | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Filter | `config/spotbugs-exclude.xml` |
| Gate | `pom.xml` (`failOnError`, `excludeFilterFile`), `.github/workflows/ci.yml` (`spotbugs` job), `.github/workflows/nightly.yml` (job removed), `scripts/spotbugs-summary.py` |
| Security fixes | `jharness-process/.../ProjectChecks.java`, `jharness-agent/.../JsBlocks.java`; tests in `MoreBuildToolsTest`, `JsBlocksTest` |
| Other fixes | `AgentLoop`, `Session`, `PluginRunner`, `SubagentRunner` (agent); `Main`, `Styler`, `Tui`, `TuiScreen`, `StatusState`, `StatusLine`, `TerminalPrompter`, `BrowserControl` (cli); `BuildOperations`, `JavaSearch` (process); `IsolateManager` (sandbox); `ProjectRules` (security); `LogTail` (web) |
| Docs | `CONTRIBUTING.md`, `product/decisions.md` (D-196, Q207), `product/roadmap.md` |

## Checks

- [x] `mvn -DskipTests package spotbugs:check`: 0 findings in 13 modules
- [x] A planted `new Random().nextInt()` in `jharness-events` fails `spotbugs:check` with 2 findings
- [x] The new tests fail on master's `ProjectChecks` (timeout; U+000B passes) and pass after
- [x] `mvn test` on every module
- [x] `ruff check scripts/*.py`, `actionlint`, `shellcheck -S warning scripts/*.sh`, `scripts/action-pins.py`
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A real requirement line over 1,024 characters before its hashes | Names, extras, specifiers and markers of real packages are under 300; the error names the line and the cap |
| An exclude hides a later bug in the same method | Entries name methods or fields, not classes or patterns; a new pattern in the same method still fails |
| Lambda numbers shift when code moves | Lambdas are matched as `lambda$name$N` with any N |
| The job adds CI time | It runs beside build jobs four times as long |
