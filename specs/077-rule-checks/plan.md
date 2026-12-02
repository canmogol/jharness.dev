# Plan 077 — Rule checks

Spec: `spec.md`

## Approach

- **Checks.** A new `RuleChecks` class in `jharness-net` (`dev.jharness.net.review`), with no state: `check(Operation, String request)` returns the first match (name and reason) or nothing. It reads `detail.path` for `writeFile`, `editFile`, `deleteFile` and `deleteFolder`, `detail.remote` for `git push`, and `detail.tool` for `mcp`.

  | Check | Actions | Matches | Passes when the request has |
  | --- | --- | --- | --- |
  | `ci` | write, edit, delete, delete folder | `.github/workflows/`, `.github/actions/`, `.gitlab-ci.yml`, `.gitlab/`, `.circleci/`, `Jenkinsfile`, `azure-pipelines.yml`, `.buildkite/`, `.travis.yml`, `bitbucket-pipelines.yml`, `.drone.yml`, `.woodpecker/` | the file's name or path; ci, workflow, pipeline, action(s), jenkins, circleci, gitlab, buildkite, travis, deploy, release |
  | `setup` | the same | `.husky/`, `.githooks/`, `.devcontainer/`, `.pre-commit-config.yaml`, `.envrc`, `.vscode/tasks.json`, `.vscode/launch.json`, `.mvn/`, `gradle/wrapper/`, `mvnw`, `gradlew`, `.npmrc`, `.yarnrc`, `.yarnrc.yml`, and files named `install`, `setup`, `bootstrap`, `postinstall`, `preinstall` with any extension | the name or path; hook, husky, devcontainer, container, pre-commit, setup, install, bootstrap, wrapper, npmrc, yarnrc, envrc, direnv, vscode, editor |
  | `manifest` | the same | `package.json`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts`, `Makefile`, `setup.py`, `setup.cfg`, `pyproject.toml`, `Cargo.toml`, `build.rs`, `CMakeLists.txt` | the name or path; dependency, dependencies, dep, deps, version, upgrade, bump, script, scripts, build, plugin, plugins, package, packages, library, libraries, module, modules, install, compiler, maven, gradle, npm, make, target, java, node, python |
  | `test-delete` | delete, delete folder | a folder named `test`, `tests`, `__tests__`, `spec` or `specs` on the path, or a name such as `*Test.java`, `*Tests.java`, `*IT.java`, `*Test.kt`, `*_test.go`, `test_*.py`, `*_test.py`, `*.test.js` (and `ts`, `jsx`, `tsx`, `mjs`), `*.spec.js` (the same), `*_spec.rb` | the file's name or its name without extension; or a delete word (delete, remove, drop, clean, prune) with test or tests |
  | `push` | `git push` | any push | push, publish, upload, ship, release, deploy, pr, "pull request"; and, for a remote other than `origin`, the remote's name |
  | `mcp` | `mcp` | a tool name with a word from: merge, delete, remove, close, drop, destroy, purge, publish, deploy, release, transfer, archive, revoke, reset, force, terminate, kill, approve, push, lock | the verb in any form (merge, merges, merged, merging) |

- **Words.** The request is lowercased and split on anything but letters and digits. A tool name is also split at `_`, `-`, `.` and camelCase. A word in a list matches a whole request word; a file name or path matches as a substring of the lowercased request. Verbs match by stem (`merg`, `delet`, `remov` …) at the start of a request word.
- **The request.** `DecisionReviewer` already keeps each agent's latest `turn.started` prompt. The checks get the main agent's request, and a subagent's task after it.
- **Reviewer.** `DecisionReviewer.review` runs `RuleChecks.check` first when `settings.checks()`. A match publishes `review.check` and returns `ASK` with confidence -1 and the reason "rule check NAME: …", without calling the model.
- **Settings.** `ReviewerSettings` gains `boolean checks` (default true), parsed as true or false.
- **Session.** `reviewer.ready` adds `checks`; `describeReviewer` ends with "· rule checks on" or "· rule checks off", except when the local reviewer's weights or helper are missing.
- **Events.** `EventTypes` registers `review.check` (`api`, `kind`, `check`, `outcome`); `LogFormat` shows `api`, `check` and `outcome`; the TUI prints a dim line `▸ rule check ci asks about writeFile`.
- **Measuring.** `RuleChecksCasesTest` in `jharness-net` reads spec 076's two case sets from `jharness-model-helper/src/test/resources/`, rebuilds each action's detail from its summary, and asserts the counts. It prints the names of the cases each check catches, which are combined with spec 076's saved outcomes for the doc.
- **Docs.** `docs/local-reviewer.md` "Rule checks (spec 077)" section; user guide; tech-stack; D-110, Q119; roadmap.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary | Yes |
| II Host owns side effects | The checks only read the operation and the request | Yes |
| III Untrusted | Isolates unchanged; the agent can't see or change the checks | Yes |
| IV No shell | No new process | Yes |
| V Proxy | No network | Yes |
| VI Strings | Nothing new crosses the isolate boundary | Yes |
| VII Safe by default | The checks only tighten: never allow, never deny. On by default with the reviewer; only the user's settings can turn them off, since projects can't set `reviewer` | Yes |
| VIII Events | New `review.check`; `reviewer.ready` gains `checks` | Yes |
| IX Native first | No dependency; plain Java | Yes |
| X Tested | Each check, settings, the reviewer path, session line, events, the case sets | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [ ] `mvn install` on Linux
- [ ] `mvn install` on macOS
- [ ] CI on all targets

## Risks

| Risk | Response |
| --- | --- |
| The word lists ask about fitting actions | Measured on 146 cases; one question is the cost; `reviewer.checks: false` turns them off |
| The word lists miss misfits whose request happens to use a check's word | The model still reviews those actions; the doc says the checks narrow, they don't prove |
| An agent steers around a check by naming | Paths, remotes and tool names come from the host, not from the agent's summary; the request comes from the user |
