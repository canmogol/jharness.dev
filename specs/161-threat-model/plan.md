# Plan 161 — Threat model

Spec: `spec.md` · Status: Draft · Created: 2026-12-13

## Approach

- Read the constitution, the security decisions (D-003–D-012, D-022, D-031, D-049–D-056, D-066, D-083, D-108, D-126, D-130, D-133, D-167, D-192), `SECURITY.md`, `docs/security-suites.md` and `SecuritySuite`.
- List the test methods of every module and map each threat to the tests that prove it; read the product code where a test's coverage was unclear (hooks, commands, the viewer's binding and CSP, TLS, the workflows).
- Where the product already enforces a rule but no test proves it, write the test and show it fails with the check removed (regression-first).
- Write `ThreatModelTest` against the document: it reads the test sources by file, not by reflection, so a test in any module can be named from the testkit.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Docs and test code only | Yes |
| II Host owns side effects | No host change | Yes |
| III Untrusted | No isolate change; `ArchitectureTest`'s widening rule is unchanged | Yes |
| IV No shell | No process change | Yes |
| V Proxy | No network change; a new rule keeps TLS checks to the JDK | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No approval, trust or secret change; tests prove existing refusals | Yes |
| VIII Events | No new action | Yes |
| IX Native first | No dependency added | Yes |
| X Tested | Every rule named in the model has a test or is a listed gap; the new tests fail with their check removed | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Document | `docs/threat-model.md` |
| Check | `jharness-testkit/src/test/java/dev/jharness/testkit/ThreatModelTest.java` |
| Workflow check | `jharness-testkit/src/test/java/dev/jharness/testkit/WorkflowSafetyTest.java` |
| TLS rule | `ArchitectureTest` (`TLS checks`) |
| Gap tests | `HookTest`, `CommandTest` (`jharness-agent`), `SessionViewerTest` (`jharness-web`) |
| Docs | `SECURITY.md`, `docs/security-suites.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -pl jharness-testkit -am test -Dtest=ThreatModelTest,WorkflowSafetyTest,ArchitectureTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] `mvn -pl jharness-agent,jharness-web -am test -Dtest=HookTest,CommandTest,SessionViewerTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] With the hook and command checks removed and the viewer bound to all addresses, the three new tests fail; restored, they pass
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| The model names tests that prove less than the row says | Each row was mapped by reading the test; the suites stay the end-to-end evidence |
| A renamed test breaks an unrelated pull request | The failure names the row and the missing reference; the fix is one line in the document |
| A `path#text` check holds text the file keeps after the check itself is gone | Text is picked from the check's own failure message or command |
