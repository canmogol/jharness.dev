# Spec 184 — Keychain block

Status: Draft · Phase: After v0.1 · Created: 2026-12-15

## Summary

Spec 179's `ESC-08` showed that on macOS a sandboxed child (a trusted project's build, a user's MCP server) reads keychain items through securityd and reads `~/Library/Keychains` (T-65, F-07). The user settled it on 2026-12-14: "Test first, then block". `ESC-08` loses its recorded exception and `ChildSandboxTest` checks the profile, both seen failing on the Mac first; then the Seatbelt profile gets the block written in spec 179's plan. Before the PR, the Mac checks what it could break: git over https, npm, Maven, an MCP server, https from a child and the native smoke. A tool that kept its token in the keychain gets a hint and a user guide section naming the other ways to pass it.

## Roadmap items

- The macOS sandbox keeps every child from the keychain (securityd and `~/Library/Keychains`), with TLS trust still working and a hint for tools that kept a token there (D-220, spec 184)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user on macOS knows a trusted build or an MCP server can't read their keychain | User, 2026-12-14 |
| — | A user whose MCP server or tool kept its token in the keychain learns how to pass it instead | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Mach services | After `(allow mach-lookup)`: `(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.security.agent") (global-name "com.apple.security.agent.login"))` |
| Files | `(deny file-read* file-write* (subpath …))` of the real user's `~/Library/Keychains` (`user.home`), as given and as its real path when they differ, as the last rule of every profile so no grant reopens it |
| Stays open | `com.apple.trustd` and `/Library/Keychains/System.keychain`: TLS trust evaluation needs them |
| `ESC-08` | The `KNOWN` entry goes; a reached item, login keychain state or file fails the case on macOS |
| Tool hint | `api.tool`'s result on macOS, when the run failed and its output names the keychain (`keychain`, `keyring`, `SecItem`, `errSec`, `securityd`, "One or more parameters passed to a function were not valid"): pass the token through `env` in `~/.jharness/tools/TOOL.json` or a credential file given back with `reads` |
| MCP note | A stdio server that fails to start with such stderr: its error adds `secretEnv` in `~/.jharness/settings.json` with the value in `~/.jharness/secrets` |
| Docs | User guide (Build tools: "Tokens kept in the keychain", MCP, troubleshooting), `docs/threat-model.md` (T-65, F-07 fixed), `docs/security-suites.md`, D-220, Q231, the roadmap; spec 179's plan section marked applied |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `ChildSandboxTest#seatbeltProfileDeniesTheKeychain` and `ESC-08` without its exception fail on master on the Mac, before the change. |
| AC-02 | Every Seatbelt profile has the Mach denies right after `(allow mach-lookup)` and the keychain folder deny after every allow, even with every grant; it names neither trustd nor `/Library/Keychains`. `ESC-08` passes on macOS. |
| AC-03 | On the Mac, with the block: `api.git({op: 'fetch'})` on a public https remote through the proxy, `npm ci`, `mvn -q -o validate`, an MCP server that starts and lists its tools, `curl` over https from a child, and the native smoke `--security` all work; a keychain token store fails to read. Each result is in plan.md's Checks. |
| AC-04 | A failed tool run on macOS that names the keychain gets a hint naming `env` and `reads`; an MCP server that fails that way gets a note naming `secretEnv`; neither on Linux, on success or for other failures. |
| AC-05 | The user guide, the threat model (T-65, F-07 fixed), `docs/security-suites.md`, D-220, Q231 and the roadmap say so; spec 179's plan section is marked applied. |

## Out of scope

- Blocking other Mach services.
- A keychain grant for one tool (no tool needs one yet; a token goes through `secretEnv`, `env` or `reads`).
- Linux secret stores (GNOME Keyring, KWallet, the kernel keyring): not looked at here.

## Dependencies and assumptions

- No new dependency.
- The checks need the reference Mac with npm, Maven, node and `/usr/bin/security`.
