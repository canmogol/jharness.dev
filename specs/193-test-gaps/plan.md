# Plan 193 — Test gaps from an outside analysis

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Check each claim of the analysis against master before changing anything; the table below says what each one was.
- For a bug: a regression test that fails on the old code, committed first, then the fix.
- `StreamRedactor` (new, `jharness-process`) holds the streaming redaction; `Capture`, `Background` and `Live` feed it before they keep or cut anything.
- The git sweep uses spec 017's `GitServer` (real https remote through the real proxy and sandbox) so pull, push, fetch and switch with update run for real. Every hostile program leaves a marker; a control run of plain git shows the markers work.
- The proxy changes build on PR #294's `refuse()` (it logs `network.refused`), merged first.
- The coverage floors were measured with `mvn -Pcoverage verify` on this branch (Linux x86-64, the dev machine), then lowered by 2 points.

## The analysis's claims

| Claim | Found | Done |
| --- | --- | --- |
| Redaction runs after the cuts, so a secret across the 1 MiB or tail cut leaks in part | True; also the tail buffer's own trim, and a live process's stderr wasn't redacted at all (it holds MCP and language servers' proxy URL) | `StreamRedactor` before every cut |
| Background processes and incremental output may not redact the same way | `Background` already held a secret's start for the next read; a secret inside another, or overlapping one, could still leave characters | Same `StreamRedactor` |
| `CommandExecutionTest`'s redaction test never checks events | True | It checks `process.completed` and every event |
| The proxy forwards the client's `Host` | True | `Host` is the checked authority |
| Duplicate `Content-Length`: the first wins, both forwarded; `-N`, `+N` parse | True (`Long.parseLong`) | 400 and `network.refused` |
| No sweep of `api` against a deny-all gate | True (per-method tests only) | `DenyAllSweepTest` |
| `diff.external`, textconv, merge drivers, includes may run programs | `diff.external` and textconv: already off (`--no-ext-diff --no-textconv`); merge drivers: never run, merges are fast-forward only; includes: `--show-scope` already reports them as `local`. Not in the analysis but found: `merge.verifySignatures` ran `gpg.program` in a fast-forward, and `core.alternateRefsCommand` runs in fetch negotiation | Tests for all; `merge.verifySignatures=false`, `push.gpgSign=false`, three risky keys |
| `UNATTENDED` decisions untested per kind | Partly: `CallerCredentialsTest` and `ApprovalsTest` cover the proxy and headless; no per-kind, per-mode test | `UnattendedDecisionsTest` |
| No unit tests for `PortForward`, `Reads`, `TuiCommands`, `LspServer`, `McpServers`, `ModelProfiles`, the agent stores | See the coverage table below | Tests where nothing reached the class |
| Real-process tests skip silently | True: `assumeTrue(sandbox.available())` | CI fails on such a skip |
| No coverage floor | True: JaCoCo is a report only (D-136) | Aggregate floors for four packages |
| The four kill-tree tests sleep 2.5 to 4.5 s each | True (about 14 s together) | One test, four shapes at once (about 3.5 s) |

## Unit tests per class

Lines covered, from this branch's JaCoCo reports (2026-12-15, Linux x86-64): the module's own tests, and the aggregate over every module's tests.

| Class | Module's tests | All tests | Covered by | Done |
| --- | --- | --- | --- | --- |
| `PortForward` | 62 % | 62 % | `BackgroundProcessesTest` (spec 093's `listen`), Linux only | `PortForwardTest`: both ways, loopback only, a late bridge, no bridge, a taken port, close |
| `Reads` | 98 % | 98 % | `ReadsApiTest` (5 tests through `api.readFile` and `api.readBytes`) | None needed |
| `TuiCommands` | 84 % | — (cli isn't in the aggregate) | `TuiTest`, `TuiLiveTest` and the other `Tui*Test`s drive every command | None needed |
| `LspServer` | 87 % | 87 % | `LanguageServersTest`, `LspConnectionTest`, `ProcessUsageTest` | None needed |
| `McpServers` | 0 % | 89 % | `McpSessionTest` and `ExtensionReloadTest` in `jharness-agent` (start, list, call, reload with real stdio servers); `DenyAllSweepTest` | None needed: a unit test would need the same stdio server |
| `ModelProfiles` | 95 % | 95 % | `SettingsTest`, `InstructionsSettingsTest`, `PriceSettingsTest` and the other settings tests | None needed |
| `AgentStore`, `CommandStore`, `FunctionStore`, `MountStore`, `SkillStore` | 85 to 88 % | 85 to 88 % | `CustomAgentTest`, `CommandTest`, `FunctionsTest`, `MountsTest`, `SkillsTest` | None needed |

Floors (`scripts/coverage-floors.txt`): `net` 92.8 % measured, floor 90.8; `process` 88.2, 86.2; `sandbox` 87.3, 85.3; `security` 91.0, 89.0.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency added; JaCoCo's aggregate goal is the pinned plugin | Yes |
| II Host owns side effects | No new side effect; processes still start only in `ProcessRunner` | Yes |
| III Untrusted | A hostile repository's config and a hostile client of the proxy lose ways in | Yes |
| IV No shell | No process change but redaction | Yes |
| V Proxy | The proxy sends the checked host and refuses ambiguous lengths | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit removed; git and the proxy are stricter | Yes |
| VIII Events | The proxy's new refusals emit `network.refused`; no new action | Yes |
| IX Native first | No new library; `StreamRedactor` is plain Java | Yes |
| X Tested | Regression tests first for each bug; sweeps for `api`, git and unattended decisions; CI gates for skipped sandbox tests and coverage drops | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Redaction | `jharness-process/.../StreamRedactor.java`, `ProcessRunner.java` (`Capture`, `Background`, `Live`) |
| Git | `GitOperations.java` (`HARDENING`, `RISKY_KEYS`) |
| Proxy | `jharness-net/.../EgressProxy.java` (`plain`) |
| Tests | `OutputRedactionTest`, `StreamRedactorTest`, `GitHostileConfigTest`, `PortForwardTest`, `ProcessChaosTest#theTimeoutKillsEveryShapeOfTree` (process); `EgressProxyTest` (net); `DenyAllSweepTest` (sandbox); `UnattendedDecisionsTest` (security); others in the table above |
| CI | `scripts/sandbox-skips.py`, `scripts/coverage-summary.py`, `scripts/coverage-floors.txt`, `scripts/test-gates-test.py`, `jharness-testkit/pom.xml`, `.github/workflows/build.yml`, `.github/workflows/ci.yml` |
| Docs | `docs/threat-model.md`, `CONTRIBUTING.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [ ] `mvn -B -ntp -Pcoverage verify` (all modules)
- [ ] `ruff check scripts/*.py`, `python3 -I scripts/test-gates-test.py`, `actionlint`
- [ ] Each regression test fails on the old code (run before its fix)
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A secret's start at the very end of a stream is held, then output when the stream ends | It is shown then: an unfinished prefix isn't the secret; while the stream runs it waits |
| Redaction work per read grows with the secret's length | Secrets are short (tokens, the proxy password); the scan only looks back one secret's length |
| A floor set on the dev machine is below CI's level | Floors only catch drops; CI's level is the same or higher, since it has every build tool |
| A sandbox test skips for another reason on CI | Only "no OS sandbox" and "needs the OS sandbox" count; a missing tool or an old macOS doesn't |
