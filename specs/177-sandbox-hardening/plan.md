# Plan 177 — Sandbox hardening

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Read D-048, D-049, D-052, D-066, D-134, D-197, `docs/threat-model.md` (T-20, T-26, T-45, F-02, F-03, F-06), `ChildSandbox`, `ToolDefinition`, `BuildOperations`, `GitOperations`, the agent, skill and function loaders and `SecuritySuite`.
- Regression tests first, each run red before its fix: the widened hidden list, the hidden workspace files, git's exception, `reads`, the hint, the three loaders, and `ESC-07` with the new canaries.
- `ChildSandbox` gets the list, the deny list (from `Policy`) and a `Reads` grant; it computes one run's hidden paths and uses them in both the bubblewrap arguments and the Seatbelt profile.
- A small `UserFiles` check in `jharness-agent` for the three loaders, with the tools' wording.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or binary | Yes |
| II Host owns side effects | Children only lose reads; the host decides what each run sees | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; argv only | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | More hidden by default; giving a file back is only in the user's own tool files, read-only, never `~/.jharness`; too many matches fail closed | Yes |
| VIII Events | No new action; `process.started` is unchanged | Yes |
| IX Native first | Plain JDK file APIs; the native smoke runs the suites | Yes |
| X Tested | Every fix has a regression test that failed first; `ESC-07` in both suites | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Hidden list, deny list, `Reads`, per-run hidden paths | `jharness-process/.../ChildSandbox.java` |
| `reads` key | `jharness-process/.../ToolDefinition.java` |
| Grants and hint | `jharness-process/.../BuildOperations.java` |
| git's exception | `jharness-process/.../GitOperations.java` |
| Deny globs without the built-ins | `jharness-security/.../DenyList.java` |
| Session wiring | `jharness-agent/.../Session.java` |
| Loader checks | `jharness-agent/.../UserFiles.java`, `AgentDefinition`, `SkillLibrary`, `FunctionLibrary` |
| Canaries and `ESC-07` | `jharness-testkit/.../World.java`, `SecuritySuite.java` |
| Fixed follow-ups | `ThreatModelTest`: a follow-up marked `Fixed` needs no threat naming it, and no threat may name it as a gap |
| Docs | `docs/threat-model.md`, `docs/security-suites.md`, `docs/user-guide.md`, `docs/extensions.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-agent -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=SecuritySuiteTest,ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] The new tests fail with their fix removed
- [x] Native smoke `--security` on Linux: 42 of 42 pass
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A build needs a hidden file (private registry, mirror, signing key) | The hint names the file and the `reads` entry; the user guide lists both |
| Tests that read `*.pem` or `*.key` fixtures fail | Same hint and `reads` entry for workspace globs |
| Walking a large workspace on every run | The walk skips `.git` and stops at hidden folders; about 0.3 s for this repository's 28,000 files on the JVM; git, the most frequent child, skips it |
| Too many matches for one bubblewrap command line | More than 2,000 refuse the run with the reason |
| Seatbelt differs from bubblewrap | The profile is tested as text; the suites on the Mac prove it |
