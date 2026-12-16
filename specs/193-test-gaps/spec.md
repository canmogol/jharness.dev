# Spec 193 — Test gaps from an outside analysis

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

An outside analysis of the code (the user, 2026-12-15) named places where a security rule had no test, or a test that didn't prove it. Each claim was checked against master first. Three were real bugs: `ProcessRunner` cut output before it redacted secrets, so a secret across the 1 MiB cut or the tail's cut left a prefix or suffix in the result and in `process.completed`, and a live process's stderr (quoted in MCP and language server start errors, holding the proxy URL with its password) wasn't redacted at all; a fast-forward merge (`pull`, `switch` with `update`) ran the repository's `gpg.program` when its config set `merge.verifySignatures`; and fetch negotiation ran `core.alternateRefsCommand` for an alternate object store the repository can list itself. The egress proxy forwarded a client's `Host` header unchanged and accepted duplicate, signed or negative `Content-Length`s. This spec fixes those with a regression test first, adds the missing sweeps (every `api` method against a deny-all gate, every git operation against a hostile config, every permission kind unattended), unit tests where a class had none, and CI gates: a sandbox test that skips on a runner that has the sandbox fails, and coverage of the security packages can't drop unseen.

## Roadmap items

- Test gaps from the outside analysis: redaction before cuts, the proxy's `Host` and `Content-Length`, a deny-all `api` sweep, hostile git config, unattended decisions, unit tests, sandbox-skip and coverage gates (D-225, spec 193)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A secret never shows in part, wherever the output is cut | User, 2026-12-15 |
| — | A repository's config can't make any git operation JHarness runs start a program | User, 2026-12-15 |
| — | A request through the proxy goes to the host that was checked, with a body length the proxy and the server read the same way | User, 2026-12-15 |
| — | A security test that didn't run fails CI instead of passing as skipped | User, 2026-12-15 |

## Design

| Part | Choice |
| --- | --- |
| Redaction | `StreamRedactor` replaces secrets as output arrives, before anything is cut: every character of any secret's occurrence, a run of them by one `***`; an end that a secret starts with waits for the next read, and an occurrence that started before that end carries its mask into it. `Capture` (results and `process.completed`), `Background` (reads, tails, its event) and `Live`'s stderr (4 KB, quoted in start errors) all use it; `Live` hides the proxy password. Sizes and truncated flags count the redacted output. What still waits when a result is taken early (a stop, a reader that didn't end) is left out |
| Git | The hardening prefix adds `merge.verifySignatures=false` and `push.gpgSign=false`. `RISKY_KEYS` (network ops refuse) adds `core.alternateRefsCommand`, `core.gitProxy` and `remote.*.vcs`. Merges stay fast-forward only, so no merge driver runs; diffs keep `--no-ext-diff --no-textconv`. `--show-scope` shows an included file's keys with the including file's scope (`local`), so includes are covered by the same checks |
| Proxy | Plain-http requests get `Host` set to the checked target's authority, the client's `Host` lines dropped. A `Content-Length` that appears twice, or isn't only digits (a sign, a space inside, empty), or is too long is refused with 400 and `network.refused` (RFC 9112 §6.3), before any rule or connection |
| Sweeps | `DenyAllSweepTest`: every method `HostApi` exports, by reflection, with arguments that pass its own checks, against a gate that denies everything; each asks the gate, is refused and runs nothing. No method is exempt today; the exempt list is in the test with a reason per entry. `GitHostileConfigTest`: every git op with diff, textconv and merge drivers, signature checks, editors, fsmonitor and pager set in `.git/config`, and again through `include.path` and `includeIf` to workspace files. `UnattendedDecisionsTest`: every kind in every mode |
| Unit tests | `PortForward`, `ModelProfiles`, `TuiCommands`, `Reads` and the agent stores where a class had none and nothing else reached it (plan.md lists what covers the rest) |
| CI | `scripts/sandbox-skips.py` after the JVM tests on every Linux and macOS job: a skip whose reason is "no OS sandbox" or "needs the OS sandbox" fails. `jharness-testkit` builds JaCoCo's aggregate report under `-Pcoverage`; `scripts/coverage-summary.py --floors scripts/coverage-floors.txt` fails linux-amd64 when `sandbox`, `process`, `net` or `security` covers fewer lines than its floor (today's level minus 2 points). The four timeout kill-tree tests become one that runs the four shapes at once |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A secret across the full output's cut, the tail's cut, the tail buffer's trim, two reads, a background process's buffer or a live process's stderr window leaves no character in `ProcessResult`, `process.completed`, a background read or `stderr()`; each test failed on the old code. |
| AC-02 | No git operation JHarness runs starts a program named by the repository's config, set directly or through an included workspace file; keys only a network op would run refuse fetch, pull and push. The merge-signature and alternate-refs tests failed on the old code. |
| AC-03 | A plain-http request reaches the upstream with `Host` naming the checked target; duplicate, signed, negative, empty or non-digit `Content-Length`s get 400 and `network.refused`, and nothing is sent upstream. |
| AC-04 | Every exported `api` method asks the gate and is refused by a deny-all gate without running anything; a new exported method fails the sweep until it is listed. |
| AC-05 | An unattended agent gets, for every operation kind in every mode, what D-010, D-041, D-065 and spec 069 say, and never reaches the user's prompter. |
| AC-06 | The classes the analysis named have unit tests, or plan.md names what covers them. |
| AC-07 | CI fails on a skipped sandbox test on Linux and macOS, and on linux-amd64 when a security package's aggregate line coverage drops below its floor; both scripts have their own cases in the lint job. The kill-tree checks run in one test. |
| AC-08 | D-225, Q236, the threat model's tests column, `CONTRIBUTING.md` and the roadmap say so. |

## Out of scope

- Redacting an MCP server's stdout (the JSON-RPC stream to the client); only its stderr reaches messages.
- Request smuggling through `Transfer-Encoding`: the proxy already refuses it (411).
- Coverage floors for other packages, and branch coverage floors.

## Dependencies and assumptions

- Builds on PR #294 (spec 185), which adds `network.refused` for the proxy's own refusals.
- No new dependency; JaCoCo's `report-aggregate` is the plugin already pinned.
