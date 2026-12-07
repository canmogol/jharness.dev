# Spec 102 — Static analysis in CI

Status: Done · Phase: After v0.1 · Created: 2026-12-07

## Summary

The build ran javac with its default warnings, and nothing else read the code. The constitution's rules were checked by one architecture test that scanned eleven of the twelve product modules. Now:
- every compile runs all of javac's lint checks and Error Prone, and a warning fails the build;
- the architecture test reads its module list from the root pom and checks more of the constitution;
- CI also runs CodeQL, shellcheck, actionlint and ruff;
- Dependabot keeps the dependencies and the actions current.

Turning the checks on found real bugs. Case changes used the system locale, so with a Turkish locale `accept-edits` wasn't recognized, and every tool definition with a `string` field was refused. `jharness-cli` replaced the parent's compiler settings instead of adding to them, so it had none of the checks. And fifteen `cmd | grep -q` lines in the workflows could fail at random under `pipefail`.

It's the first of four testing specs. Property tests and fuzzing come next, then a release check on clean machines, then splitting `Tui`.

## Roadmap items

- Static analysis in CI: all javac lints and Error Prone as errors, more architecture rules, CodeQL, script and workflow linters, Dependabot (D-135, spec 102)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Mistakes a tool can find are found by the build, not by me or by the agent's luck | User, 2026-12-07 ("Let's focus on more testing"; "I want all four specs") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every module compiles with `-Xlint:all` and `-Werror`, main and test code. Two lints are off: `serial`, because no exception class is serialized, and `processing`, because picocli's generator reads its annotations without claiming them. The two FFM calls in the model helper say `@SuppressWarnings("restricted")` where they are made. |
| AC-02 | Error Prone runs on every compile. Its error checks and the warnings that point at bugs fail the build. The checks turned off are named in the root pom with the reason: style only, or wrong for this code. Every finding was fixed or turned off; none is suppressed in the code without a comment saying why. |
| AC-03 | Case changes that aren't for the user's own text use `Locale.ROOT`. With the default locale set to Turkish, `PermissionMode` reads and writes `accept-edits`, and a tool definition with a `string` field loads. Both regression tests failed before the fix. |
| AC-04 | `ArchitectureTest` reads the product modules from the root pom's `<module>` list, so `jharness-mcp`, which wasn't scanned, is scanned now, and a new module is too. New rules: <ul><li>engines and contexts are built only in `IsolateManager` and `AgentIsolate`, which makes each run's fresh context;</li><li>no product code widens an isolate (`HostAccess.ALL`, a sandbox policy other than `UNTRUSTED`, or `allowAllAccess`, `allowIO`, `allowNativeAccess`, `allowCreateThread`, `allowCreateProcess`, `allowHostClassLookup`, `allowHostClassLoading`, `allowEnvironmentAccess`, `allowPolyglotAccess`);</li><li>shell names appear only in `ToolDefinition`'s refused list;</li><li>events are built only in `EventBus`.</li></ul> A test proves each rule catches a violation. |
| AC-05 | A `lint` job in `ci.yml` runs shellcheck (warnings and up) on `scripts/*.sh`, actionlint on `.github/workflows/` with shellcheck on their `run:` blocks, and ruff on `scripts/*.py`, and fails on a finding. Each tool is a pinned release checked against a pinned SHA-256. A piped `grep -q` in a workflow becomes `grep … >/dev/null`, which reads all its input. |
| AC-06 | A CodeQL workflow scans the Java code with the `security-extended` queries on pull requests to `master`, on pushes to `master` and once a week. |
| AC-07 | `.github/dependabot.yml` checks Maven and GitHub Actions weekly, with each one's updates grouped into one pull request. |
| AC-08 | D-135, Q146, the roadmap and `CONTRIBUTING.md` (what the build checks and how to run the linters locally) say so. |

## Out of scope

- NullAway: it needs nullness annotations across the code base. It can come later.
- SpotBugs: it overlaps Error Prone and CodeQL.
- ESLint for the web viewer's scripts.
- A coverage gate. Coverage comes as a report in spec 103.

## Dependencies and assumptions

- Error Prone is a compiler plugin: it runs only at build time and isn't in the binary, so Native Image (Article IX) doesn't apply. It needs `--add-exports` for `jdk.compiler`, in `.mvn/jvm.config`.
- The repository is public, so CodeQL is free.

## Open questions

None.
