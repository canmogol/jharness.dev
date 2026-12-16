# Plan 194 — Socket escapes

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Read D-048, D-049, D-134, D-213, D-215, `docs/threat-model.md` (T-20, T-41, T-63, T-65), `ChildSandbox`, `ChildSandboxTest`, `SecuritySuite`.
- Linux first, regression tests first, each run red on the old code: a test-made runtime folder, host-bound sockets outside, in the home and in the workspace, the real buses when they exist, an abstract socket, and a scan from inside.
- `ChildSandbox` empties the runtime folders and binds `/dev/null` over every host-bound socket a run would see.
- macOS after spec 184 merges: trace the Mach lookups of the shipped tools on the Mac, then replace `(allow mach-lookup)` with the list, test first.

## Mach services traced on macOS

The process module's real-tool tests (git over https, Maven, Gradle, npm, pnpm, Yarn, Go, uv, pip, `rg`), an MCP server's session test and the security suite ran on macOS 27 with `(allow mach-lookup (with report))`; the unified log named every lookup a child made. Cargo isn't installed on the Mac and wasn't traced.

| Service | Looked up by | Kept |
| --- | --- | --- |
| `com.apple.system.notification_center`, `com.apple.system.opendirectoryd.libinfo`, `com.apple.logd` | nearly every program (libSystem) | Yes |
| `com.apple.system.opendirectoryd.membership` | the JDK, Python | Yes |
| `com.apple.cfprefsd.agent`, `com.apple.cfprefsd.daemon` | curl, git, the JDK, Node, pnpm, uv | Yes: cfprefsd checks the client's own sandbox, which allows no preference writes |
| `com.apple.SystemConfiguration.configd` | curl, git, the JDK, uv | Yes |
| `com.apple.SystemConfiguration.DNSConfiguration` | Node | Yes |
| `com.apple.trustd.agent` | pnpm | Yes, with `com.apple.trustd` |
| `com.apple.bsd.dirhelper` | Apple's `/usr/bin` shims (`python3`), for the user's temp folder | Yes (seen when it was missing) |
| `com.apple.coreservices.launchservicesd`, `com.apple.lsd.modifydb` | Node (its process title) | No: LaunchServices opens apps. Node's, npm's, pnpm's and Yarn's tests pass without it |
| `com.apple.SecurityServer`, `com.apple.analyticsd` | `security`, only in `ESC-08` | No: the keychain (spec 184) |

With the list in place the same tests passed on the Mac; the only denials from children were these two rows and the regression test's own lookups.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or binary | Yes |
| II Host owns side effects | Children lose the services outside the sandbox that could act for them | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; argv only | Yes |
| V Proxy | No network change; the proxy socket stays the one way out | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Fewer services reachable by default; no setting gives them back | Yes |
| VIII Events | No new action; `process.started` is unchanged | Yes |
| IX Native first | Plain JDK file APIs | Yes |
| X Tested | Every fix has a regression test that failed first; `ESC-09` in both suites | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Runtime folders, host-bound sockets, their binds | `jharness-process/.../ChildSandbox.java` (`HostSockets`) |
| Mach service list | `jharness-process/.../ChildSandbox.java` (`seatbeltProfile`) |
| Tests | `ChildSandboxTest` (Linux children, Seatbelt profile), `ESC-09` in `SecuritySuite` |
| Docs | `docs/threat-model.md`, `docs/security-suites.md`, `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -B -ntp -pl jharness-process -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=SecuritySuiteTest,ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] The new tests fail with their fix removed
- [x] Native smoke `--security` on Linux and macOS
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A build needs something under `/run` | The NixOS links and `resolv.conf`'s target are put back; paths a run names are bound back read-only; the user guide says what's gone |
| A socket vanishes between the scan and bubblewrap's start | Only sockets outside the emptied folders are bound over, where services rarely come and go; the run fails and can be retried |
| A socket bound by relative path or renamed after binding | Not in `/proc/net/unix` where it is; the emptied folders hold most services; recorded as a gap |
| A user's account comes from a directory service whose socket is under `/run` (nscd, systemd-userdb) | glibc falls back to `/etc/passwd`; an account only in the directory service shows no name to children |
| A shipped tool needs a Mach service off the list | Traced before the list is fixed; a failure there stops the change rather than ship a broken tool |
