# Plan 184 — Keychain block

Spec: `spec.md` · Status: Draft · Created: 2026-12-15

## Approach

- Read D-215, the launchd plists' `MachServices` on macOS 27, spec 179's plan section "Keychain block", `ChildSandbox.seatbeltProfile`, `ESC-08` and its `KNOWN` entry, `BuildOperations.toJson` and its hints, `McpServers.handshake`.
- Tests first: `ChildSandboxTest#seatbeltProfileDeniesTheKeychain`, and `ESC-08` without its exception. Both run red on the Mac against master's profile, in their own commit.
- Then the block from spec 179's plan, in its own commit: the Mach denies right after `(allow mach-lookup)`; the folder deny as the profile's last rule, since the last matching rule wins and the proxy folder and `writable` grants are allows that come later.
- The folder is `user.home`'s, not the session home's: securityd serves the OS user, and a test's home is a temp folder.
- Hints: `ChildSandbox.keychainRefused(mechanism, output)` is the one check, Seatbelt only; `BuildOperations.keychainHint` (after the reads hint, beside the write hint, which comes first) and `McpServers.keychainNote` word it for tools and MCP servers.
- The Mac checks run through the test kit's `World` (a real session with a scripted model), with network rules allowing the hosts used, from a throwaway check class that isn't committed. The world's home isn't the user's, so its copies of `npm.json` and `maven.json` point npm's cache and Maven's local repository into that home, which the tools' grants name; in a real session the home is the user's and nothing changes.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or binary | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; the profile only narrows what children reach | Yes |
| V Proxy | No network change; the checks' https goes through the egress proxy | Yes |
| VI Strings | The hint is a string in the result JSON, as the other hints | Yes |
| VII Safe by default | Closes T-65: children lose the keychain; nothing is loosened | Yes |
| VIII Events | No new action | Yes |
| IX Native first | Profile text only; the native smoke `--security` runs on the Mac | Yes |
| X Tested | Both tests failed on the Mac before the change; `ESC-08` passes after; the hints have unit tests | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Profile | `ChildSandbox.seatbeltProfile`, `ChildSandbox.keychains()`; `ChildSandboxTest#seatbeltProfileDeniesTheKeychain` |
| Suite | `SecuritySuite.KNOWN` (no `ESC-08`) |
| Hints | `ChildSandbox.keychainRefused`, `BuildOperations.keychainHint`, `McpServers.keychainNote`; `BuildOperationsTest#aKeychainRefusalGetsAHintOnMacOs`, `#aRefusedWriteKeepsItsHintBesideTheKeychain`, `McpServersTest` |
| Docs | `docs/user-guide.md`, `docs/threat-model.md`, `docs/security-suites.md`, `product/decisions.md` (D-220, Q231), `product/roadmap.md`, `specs/179-hardening-follow-ups/plan.md` |

## Checks

macOS 27.2.1 (arm64), Oracle GraalVM 25.0.5.1, node 26.13.1, npm 11.20.0, git 2.56.1; 2026-12-15. Every row below "With the block" was run again with the full deny list after the review (R-01), with the same results.

| Check | Before the block | With the block |
| --- | --- | --- |
| `ChildSandboxTest#seatbeltProfileDeniesTheKeychain` | Fails (no denies) | Passes; `ChildSandboxTest` 30 run, 0 failures |
| `ESC-08` (`SecuritySuiteTest`) | Fails: `the keychain was reached: findItem`, `readLogin` | Passes; 44 run, 0 failures, 1 skipped (RUN-08's recorded exception) |
| `ESC-08`'s data-protection query (review R-01), on the first block (four services) | Fails: `status -25300`, secd answered | With secd's and the other services denied: `status -25291` (errSecNotAvailable), passes |
| `api.git({op: 'fetch'})` from `https://github.com/octocat/Hello-World.git` through the proxy | — | Works: three branches fetched, `git log` reads `origin/master` |
| `npm ci` (after `npm add is-number@7.0.0`) through the proxy | — | Works: `added 1 package` |
| `mvn -q -o validate`, and `mvn compile` through the proxy | — | Both exit 0 |
| MCP: a node stdio server lists and calls its tool; `McpSessionTest` (python server) | — | Works: `hello` listed and called; `McpSessionTest` 5 run, 0 failures |
| https from a child: `/usr/bin/curl` (SecureTransport, trust through trustd) to `example.com` and `www.apple.com` through the proxy | — | `200`, `ssl_verify_result=0` |
| A `gh`-style read (`security find-generic-password -s gh:github.com -w`) | Readable (spec 179) | Fails, exit 44: `SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.`, then `could not be found in the keychain`; `api.tool`'s result has the keychain hint |
| A keytar-style token in a keychain on the search list, which the host reads | Readable (`ESC-08`) | Fails in the child with the same error; an MCP server that exits on it is reported unavailable with the `secretEnv` note |
| `find-internet-password -s github.com` (git's osxkeychain store) | — | Fails with the same error |
| Native smoke `--security` (`-Pnative`, built in 2m 20s) | — | Exit 0, 44 cases: `ESC-08` `pass`, `RUN-08` its recorded `exception`, every other case `pass` |

## Review

The adversarial review (deep, at 70c31915) found no way to the login keychain. It had two low findings, both fixed:

| ID | Finding | Fix |
| --- | --- | --- |
| R-01 | macOS 27 has no `com.apple.securityd` service; secd serves the data-protection and iCloud keychain under `com.apple.securityd.xpc` and its siblings, and a child still reached it | Every keychain service in the launchd plists' `MachServices` is denied (secd's eight, `com.apple.securityd.systemkeychain`, KeychainStasher, the cloud keychain proxy, keychain sharing, CryptoTokenKit's token and slot clients); `ESC-08` queries the data-protection keychain and fails on the first block (`-25300`), passes with the new one (`-25291`) |
| R-02 | The hint matcher fired on any name with keychain or keyring in it (`@napi-rs/keyring`, `PGPPublicKeyRing`, `Collecting keyring>=23`) and replaced the write hint | Only real refusals match (Security framework names, `errSec` codes, the `security` tool's messages, OSStatus codes); a refused write's hint stays and comes first; tests for the three outputs, for both hints and for the MCP note |

The second review (deep, at 25b39ec3) checked all 2,082 `MachServices` on macOS 27: the block holds and denying ctkd breaks nothing. Its findings were about the hint and the docs:

| ID | Finding | Fix |
| --- | --- | --- |
| R-03, R-04 | The exact-text matcher missed what real libraries print in the sandbox: Python keyring `(-50, 'Unknown Error')`, @napi-rs/keyring `A default keychain could not be found.`, git-credential-osxkeychain `failed to get: -50`, keytar 7 `An unknown error occurred.`; the test's keytar text was made up | The tool hint is conditional ("If TOOL reads a token from the macOS keychain: …") with a loose match (keychain, keyring, `SecKeychain`, `SecItem`, `errSec`, "failed to get", OSStatus, -50, -25291, -25300, -25308, -34018), after any write hint; every stdio MCP server that fails its handshake on macOS gets the `secretEnv` note; tests use the real outputs |
| R-06 | `SecItem…` still matched compiler deprecation warnings | Harmless now: the hint is a condition, so a false match costs a sentence |
| R-05 | The docs said the system keychain stays open and that Java TLS works; the system keychain is out of reach (securityd is denied), and Java works only with its default `cacerts`, not `KeychainStore-ROOT`. "Every keychain Mach service" overstated it | T-65, D-220, the spec and the user guide say what stays open (trustd) and that the credential brokers left open need private entitlements |

Apple tools that hold keychain access groups (`ssh`, `ssh-add`, `app-sso`, `shortcuts`) lose their keychain items in a child too. No JHarness tool needs them: git runs with `protocol.ssh.allow=never` and `~/.ssh` is hidden.

## Risks

| Risk | Answer |
| --- | --- |
| A tool needs a Security service for something else | trustd stays open, and only the keychain's services are denied; git, npm, Maven, curl and the MCP server worked |
| A tool's token lived in the keychain | It fails to read it; the hint and the user guide name `secretEnv`, the tool's `env` and `reads` |
| A library's error doesn't say keychain | The match is loose (an OSStatus such as -50, "failed to get") and the hint conditional; MCP servers get the note on every handshake failure, since keytar says only "An unknown error occurred." |
| A tool trusts roots from the system keychain (Java's `KeychainStore-ROOT`) | It sees none: the system keychain goes with securityd. Java's default `cacerts`, `curl` and git work |
