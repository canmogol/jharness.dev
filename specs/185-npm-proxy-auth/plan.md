# Plan 185 — Ubuntu's npm through the proxy, and every refusal logged

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Reproduce first: Node 18.19.1, npm 9.2.0 from the registry and Ubuntu noble's `npm_9.2.0~ds1-2`, `node-https-proxy-agent`, `node-http-proxy-agent` and `node-agent-base` debs, each against a logging proxy that wants credentials. Registry npm sends `Proxy-Authorization`; Ubuntu's sends none and gets `E407`.
- Regression test first: `ProxyNetworkTest#aRequestWithoutProxyCredentialsIsAnsweredOnLinuxAndLoggedEverywhere` drives the same requests with curl and fails on master.
- `ProxyBridge`: `--auth FILE`, and `firstHead` adds the header to the first head of each connection when it has none.
- `ChildSandbox`: `ProxyRoute.authFile()`, written by `wrap` for a bubblewrap run with network, before the binds (the caller's folder is bound only when it exists).
- `EgressProxy`: `network.refused` for 407, 400, 411 and over-long heads; `network.failed` beside each 502.
- Event contract: `EventTypes`, `contracts/events/events.schema.json`, `LogFormat`.
- `scripts/npm9-proxy-check.sh`: fetches Ubuntu's npm (pinned by SHA-256), puts it first on `PATH`, runs the npm cases; `--setup` for CI's `Ubuntu npm 9 cases` step in `build.yml`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | The bridge is the JHarness binary already; no new program | Yes |
| II Host owns side effects | The host writes the credentials file; the bridge only adds a header inside the run | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; the script is a developer and CI tool, never run by JHarness | Yes |
| V Proxy | Every request still goes through the proxy, its credentials and its rules; the bridge adds the run's own credentials only inside that run's network namespace, and wrong ones still fail | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | No limit removed; the head the bridge reads is capped at 16 KiB, the proxy's own limit | Yes |
| VIII Events | Refusals and upstream failures, which had none, now emit `network.refused` and `network.failed` | Yes |
| IX Native first | No library added | Yes |
| X Tested | Regression test first (fails on master), bridge unit tests, proxy event tests, Ubuntu's own npm in CI | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Bridge | `jharness-process/src/main/java/dev/jharness/process/ProxyBridge.java` |
| Credentials file | `jharness-process/src/main/java/dev/jharness/process/ChildSandbox.java` |
| Events | `jharness-net/src/main/java/dev/jharness/net/EgressProxy.java`, `jharness-events/.../EventTypes.java`, `contracts/events/events.schema.json`, `jharness-cli/.../LogFormat.java` |
| Tests | `ProxyBridgeTest`, `ProxyNetworkTest`, `ChildSandboxTest`, `EgressProxyTest` |
| Check | `scripts/npm9-proxy-check.sh`, `.github/workflows/build.yml` |
| Docs | `docs/user-guide.md`, `docs/threat-model.md`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn verify` for `jharness-events`, `jharness-net`, `jharness-process`, `jharness-cli` with `-am`, and `ArchitectureTest` and `ThreatModelTest` in `jharness-testkit`
- [x] `scripts/npm9-proxy-check.sh` on Linux x86-64; with `--auth` taken out of `wrap`, `add` fails with `E407`
- [x] The touched modules' tests on macOS arm64
- [x] `shellcheck -S warning`, `actionlint`, `scripts/action-pins.py`
- [ ] CI green

| Run, 2026-12-15 | Result |
| --- | --- |
| Logging proxy, Linux x86-64, Node 18.19.1 | npm 9.2.0 from the registry sends `Proxy-Authorization` and installs; Ubuntu noble's npm 9.2.0 sends `CONNECT registry.npmjs.org:443` with only `Host` and `Proxy-Connection`, and fails with `E407` |
| `ProxyNetworkTest`'s new case on master | Fails: the plain request through the proxy URL without credentials gets the 407 body, not the stub's |
| `mvn verify`, Linux x86-64 | Passes; one earlier run had `ModelHelperTest.tellsHowLongAReviewWaitedForTheLoad` miss by 1 ms (794 < 795), a timing test this spec doesn't touch |
| `npm9-proxy-check.sh`, Linux x86-64 | `BuildToolsTest`'s 4 npm cases, `ProxyNetworkTest` and `ProxyBridgeTest` pass with Ubuntu's npm 9.2.0; with no `--auth`, `npmAddsAndRemovesPackagesWithoutRunningTheirScripts` fails with `npm ERR! 407 Proxy Authentication Required - GET http://127.0.0.1:…/jh-dep` |
| macOS arm64 | `ProxyNetworkTest` (the 407 is logged), `ProxyBridgeTest`, `ChildSandboxTest`, `EgressProxyTest`, `EgressProxyChaosTest`, `CallerCredentialsTest`, `EventContractTest`, `BuildOperationsTest`, `ProxyRetryTest` and `BuildToolsTest` (npm 11) pass: 104 tests, 5 skipped for tools not installed there |

## Risks

| Risk | Response |
| --- | --- |
| A process in the run uses the bridge without credentials | It is in the same run and could read them from its environment or the file; the bridge is unreachable from outside the run's network namespace |
| The bridge misreads a head and breaks a tunnel | It reads only up to the first blank line of the first head; a tunnel's bytes are after it and copied untouched (`ProxyBridgeTest#readsOnlyTheHeadAndPassesTheRestAsItIs`) |
| A refusal flood fills the log | Only processes of the session reach the proxy; a tool retries a few times |
| The archive or registry URLs in the script go away | Each download is pinned by SHA-256 and fails loudly; the script names what it needs |
