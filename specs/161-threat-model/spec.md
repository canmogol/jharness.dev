# Spec 161 — Threat model

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

JHarness's security rests on many layers: isolates and the `api` facade, the OS sandbox, the egress proxy, the permission engine, `ProcessRunner`, secrets handling, project trust, MCP servers, plugins, hooks and custom agents, the browser view, the model helper and the release chain. Each has tests, but nothing says which threat each test answers, or which threats have no test. This spec writes `docs/threat-model.md`: assets, trust boundaries, attackers and a threats table that names the tests proving each mitigation, with the gaps marked and listed as follow-ups. A JVM test reads the file and fails when a named test no longer exists, so the document can't rot silently. Cheap gaps get tests now.

## Roadmap items

- A written threat model with the test behind each mitigation, its gaps as follow-ups, and a test that keeps it current (D-197, spec 161)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A security reviewer sees what JHarness protects, from whom, and which test proves each mitigation | User, 2026-12-13 |
| — | A contributor who removes or renames a security test learns that the threat model names it | User, 2026-12-13 |
| — | A threat without a test is visible as a gap with a follow-up, not hidden | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Document | `docs/threat-model.md`: assets; trust boundaries `B1`–`B11` (a Mermaid diagram and a table); attackers (`model`, `repo`, `extension`, `network`, `local`, `supply`); threats `T-NN` with boundary, attacker, threat, mitigation and tests; gaps `F-NN`; out of scope; how to keep it current |
| References | In the tests column, in backticks: `Class#method` (a JUnit test method), a suite case ID (`INJ-01`), or a repository file, optionally `path#text` that the file must still hold (script and workflow checks). A row with no test says `Gap F-NN` |
| Check | `ThreatModelTest` in `jharness-testkit`: every reference resolves (the method carries a test annotation); every row names a test or a gap; IDs run in order; boundaries and attackers are defined; every follow-up is named; every `SecuritySuite` case appears; `SECURITY.md` and `docs/security-suites.md` link the file |
| New tests for gaps | `HookTest#aUserHookOthersCanWriteIsRefused` and `CommandTest#aUserCommandOthersCanWriteIsRefused` (checks that existed without a test); `SessionViewerTest#theCspRunsOnlyThePagesOwnFiles` and `#itListensOnTheLoopbackAddressOnly`; an `ArchitectureTest` rule that no product code replaces TLS trust managers or the host name check; `WorkflowSafetyTest`: top-level `permissions:` in every workflow, no `pull_request_target`, no `github.*` expression in a `run:` block |
| Follow-ups | macOS orphans outlive the tree kill (D-056); children see deny-listed workspace files; agents, skills and functions don't refuse others-writable files; install trusts the release's own checksums, no attestation check, unsigned macOS binaries; Maven artifacts not pinned; credential files off D-048's hidden list readable to sandboxed children |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `docs/threat-model.md` has assets, trust boundaries with a diagram, the six attackers, and a threats table covering the isolate, OS sandbox, egress proxy, permission engine and prompts, `ProcessRunner`, secrets, project trust, MCP servers, plugins, hooks and custom agents, the browser view (control link, CSP), the model helper and the release chain. |
| AC-02 | Every threat names the tests that prove its mitigation or is marked `Gap F-NN`; every follow-up is listed with what would close it. |
| AC-03 | `ThreatModelTest` fails when a referenced test method, suite case or file (or its text) doesn't exist, when a row names neither a test nor a gap, and when a security suite case is missing from the model; its own cases show each failure. |
| AC-04 | The cheap gaps get tests, each shown to fail with its check removed: others-writable user hooks and commands, the viewer's CSP and loopback binding, TLS checks left to the JDK, and the workflows' permissions and run blocks. |
| AC-05 | `SECURITY.md` and `docs/security-suites.md` link the threat model; D-197, Q208 and the roadmap say so. |

## Out of scope

- Closing the follow-ups that need a product change (sandbox hiding of workspace files, signing, dependency verification).
- A new security suite case; the unit tests named are enough for the new rows.
- Rewriting `docs/security-suites.md`.

## Dependencies and assumptions

- No new dependency; JUnit only. The new tests are test code; nothing reaches the binary.
- The loopback check needs a non-loopback IPv4 address on the machine; without one it is skipped.
