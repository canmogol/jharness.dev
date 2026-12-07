# Plan 102 — Static analysis in CI

Spec: `spec.md` · Status: Done · Created: 2026-12-07

## Approach

- **What the code had (2026-12-07).**
  - With `-Xlint:all` on, javac warned 25 times. Most were `serial`; the rest were unattached Javadoc, a redundant cast, two deprecated Jackson calls, unused try resources, an auxiliary class and the FFM calls.
  - Error Prone 2.53.0 found no errors and 225 warnings. Most were style: `MissingSummary`, `StringConcatToTextBlock`, `OperatorPrecedence`. The kinds worth fixing:
    - `StringCaseLocaleUsage` (26): `PermissionMode` is a real bug.
    - `DefaultCharset` (14).
    - `ReferenceEquality` (6).
    - `NonAtomicVolatileUpdate` (2, in `SubagentRunner`).
    - `JavaTimeDefaultTimeZone` (2).
    - Also: `AddressSelection`, unused code, `ModifiedButNotUsed`, `ObjectToString`.
- **Compiler (AC-01, AC-02).**
  - The root pom's `maven-compiler-plugin` gets `-Xlint:all,-serial,-processing`, `failOnWarning`, `-XDcompilePolicy=simple`, `--should-stop=ifError=FLOW` and `-Xplugin:ErrorProne`.
  - The plugin's flags turn off the style checks, each named with its reason.
  - `.mvn/jvm.config` opens `jdk.compiler` for Error Prone.
  - `jharness-cli` appends picocli's processor and `-Aproject` to the parent's lists (`combine.children="append"`), and gives `-Aproject` to the main compile only.
  - The findings are fixed in the code. Where a finding is right in general but wrong in one place, an `@SuppressWarnings` with a comment says why.
- **Locale (AC-03).** `toUpperCase()` and `toLowerCase()` without a locale become `Locale.ROOT` wherever the text is an identifier: settings values, modes, units, tool names, operations and file extensions. `PermissionModeTest` sets the default locale to `tr` first. That test is the regression test: it fails before the fix.
- **Architecture (AC-04).**
  - `ArchitectureTest` parses `<module>` from the root `pom.xml`, leaving out `jharness-testkit`. This adds `jharness-mcp`.
  - Four new rules, each with an allowed-files list:
    - isolate setup: `IsolateManager` and `AgentIsolate` only;
    - isolate widening: no file;
    - shell names: `ToolDefinition` only;
    - event construction: `EventBus` only.
  - `rulesCatchViolations` gets a line for each.
- **CI (AC-05, AC-06, AC-07).**
  - `ci.yml` gets a `lint` job on `ubuntu-24.04`. It installs shellcheck with apt, actionlint from its release (checksum checked) and ruff with pip, then runs them. It runs beside the build matrix, so it adds no time to it.
  - `codeql.yml` uses `github/codeql-action` (`init`, `analyze`) for `java-kotlin` with `build-mode: none`, so it needs no GraalVM build, and `queries: security-extended`.
  - `dependabot.yml` covers `maven` (root) and `github-actions`, weekly, with each in one group.
- **Docs (AC-08).** D-135, Q146, roadmap, `CONTRIBUTING.md`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No change to the binary | Yes |
| II Host owns side effects | No runtime change; new rules guard it | Yes |
| III Untrusted | No isolate change; a new rule refuses any widening | Yes |
| IV No shell | No process change; a new rule keeps shell names out | Yes |
| V Proxy | No network change; `jharness-mcp` is now scanned for sockets too | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | `accept-edits` now parses in every locale; before, a Turkish locale refused it at start-up (stricter, not looser) | Yes |
| VIII Events | No new action; a new rule keeps envelopes in `EventBus` | Yes |
| IX Native first | Error Prone is build-time only and isn't in the binary; no runtime dependency | Yes |
| X Tested | Each new rule has a test that it catches a violation; the locale bug has a regression test | Yes |
| XI Spec first | This spec | Yes |

## Checks

- [x] `mvn install` on Linux, with no warnings: 835 tests pass
- [x] `mvn install` on macOS, with no warnings: 835 tests pass
- [x] shellcheck, actionlint and ruff locally with no findings
- [ ] CI on all targets, the lint job and CodeQL

## Risks

| Risk | Response |
| --- | --- |
| An Error Prone upgrade adds a check that fails the build | Dependabot's pull request shows it red; fix or turn the check off there |
| Error Prone slows the build | Measured: it adds a few seconds to a full compile |
| GraalVM's javac and Error Prone disagree | CI builds with the same GraalVM on all three targets |
