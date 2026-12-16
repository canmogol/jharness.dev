# Plan 197 — A child's root from an allowlist

Spec: `spec.md` · Status: Draft · Created: 2026-12-16

## Approach

- Read D-048, D-134, D-213, D-226, Q238, `docs/threat-model.md` (T-67, F-08 to F-11), spec 194, `ChildSandbox`, `HostSockets` and their tests.
- Regression tests first, each red on the old code: the three gap tests lose their skip; a new F-08 test (relative and moved sockets outside the allowed folders); a real child can't list a folder outside the allowlist.
- A new `RootAllowlist` in `jharness-process` computes the binds for one run from its argv, its environment, the policy and the settings; `ChildSandbox.bubblewrapArgs` puts it in place of `--ro-bind / /`. `HostSockets.covered` counts a socket as seen only inside a bound folder.
- `ProcessRunner` builds the environment before the argv, so the allowlist sees the run's `PATH`; after a failed run it asks the sandbox for paths the output names outside the run's folders.

## What the allowlist holds, and why

The process module's real-tool tests (git, Maven, Gradle, npm, pnpm, Yarn, Go, uv, pip, pytest, Cargo, `rg`), the MCP and language server tests and the security suite ran on the VPS (Ubuntu 26.04, kernel 7.0, toolchains from SDKMAN, nvm, `~/.local`, `/usr`) with the allowlist; what each read outside it was added or shown to be optional.

| Entry | Needed by |
| --- | --- |
| `/usr`, `/bin`, `/sbin`, `/lib*` | every program; on merged-`/usr` systems the four are links and stay links |
| `/etc` | `passwd` and `group` (user names), `hosts`, `ld.so.cache`, `ssl/certs`, `alternatives`, `java-*`, `gitconfig`, `mavenrc`, `localtime`. Sockets there, if any, get spec 194's cover |
| `/opt`, `/nix`, `/gnu` | toolchains installed there (JetBrains' JDKs, Homebrew on Linux under `/home/linuxbrew` is reached by its `PATH` entry), NixOS's store (its `/run/current-system` links lead there), Guix |
| `/var/lib/ca-certificates` | openSUSE's `/etc/ssl/certs` is a link there |
| `/sys` read-only | the JDK and Node read CPU and cgroup limits; sysfs holds no sockets |
| `PATH` entries, program folder, `bin` parent | nvm's Node (`bin/npm` links into `lib/node_modules`), SDKMAN's Maven and Gradle (`current` links), `~/.local/bin` tools whose packages sit in `~/.local/lib` or `~/.local/share` (uv, pipx), rustup's `~/.cargo/bin` |
| Environment paths | `JAVA_HOME` for Maven and Gradle, a language server's own variables |
| Argument paths | the JVM bridge's class path (tests), the model helper's weights, an MCP server's script with its `node_modules` |
| `~/.gitconfig`, `~/.config/git` | git's `user.name`, `user.email`, `core.excludesFile` |
| `~/.rustup` | rustup's `cargo` proxy reads its toolchains there |
| `~/.local/lib` | `python3 -m pytest` with packages from `pip install --user` |

Not bound, with what that costs:

| Not bound | Why it's fine |
| --- | --- |
| `/home` (but the folders above), `/root`, `/srv`, `/mnt`, `/media` | user data and other users' files; a tool that needs a folder there gets it through `processes.readable` |
| `/var` (but `/var/run`'s link and the CA folder) | `/var/lib` holds LXD's, Incus's and Docker's sockets; `/var/tmp` is replaced by nothing (tools fall back to `TMPDIR`) |
| `/boot`, `/lost+found`, `/snap` | not read by tools; snap programs need snapd, which the empty `/run` removed already |

## Unknown tool folders

| Case | What happens |
| --- | --- |
| A toolchain behind a `PATH` entry | Found: the entry's real folder, its parent when it is `bin`, each link on the way put back |
| A folder a tool reads by itself (a plugin folder, a toolchain it finds by name) | The run fails; when its output names the path, `process.unlisted` names it and a build's result gets a `hint` with `processes.readable` |
| A program in the workspace (`./mvnw`) | Already in the root: the workspace is bound |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or binary | Yes |
| II Host owns side effects | Children see less of the host; no side effect moves | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change: the same argv through `ProcessRunner`; bubblewrap's arguments only | Yes |
| V Proxy | No network change; the proxy socket stays the one way out | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Fewer host folders by default; `processes.readable` and `reads` add read-only folders only from the user's own settings and tool files, never `~/.jharness`; hidden paths stay hidden inside them, and they can't give back a socket cover | Yes |
| VIII Events | New `process.unlisted` for a failed run that named an unlisted folder; `process.started` unchanged | Yes |
| IX Native first | Plain JDK file APIs | Yes |
| X Tested | The gap tests fail hard; each new rule has a test that failed first; `ESC-09` in both suites | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The allowlist | `jharness-process/.../RootAllowlist.java` (new) |
| Root, ordering, covers | `ChildSandbox.bubblewrapArgs`, `ChildSandbox.wrap`, `HostSockets.covered` |
| Unlisted paths | `ChildSandbox.unlisted`, `ProcessRunner` (`process.unlisted`), `ProcessResult.unlisted`, `BuildOperations.unlistedHint` |
| Settings | `ProcessSettings.readable`, `ChildSandbox.Policy.readable`, `Session`, `Smoke` |
| Tool `reads` | `ToolDefinition.read` (any `~/PATH`) |
| Event | `EventTypes`, `contracts/events/events.schema.json`, `EventLevel`, `LogFormat` |
| Tests | `RootAllowlistTest` (new), `ChildSandboxTest`, `HostSocketsTest`, `ProcessSettingsTest`, `ToolDefinitionTest`, `ESC-09` |
| Docs | `docs/threat-model.md`, `docs/security-suites.md`, `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Performance

Measured on the VPS (8 cores, about 310 sockets in `/proc/net/unix`): `ProcessRunner` running `/usr/bin/true` 100 times in one JVM after a warm-up. A child starts faster than before (median 22 ms to 17 ms; building the arguments 9 ms to 3.5 ms), since only sockets inside the root are listed and covered. Numbers in `tasks.md` T013.

## Checks

- [x] `mvn -B -ntp -pl jharness-process -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test` (and every module's tests)
- [x] The gap tests fail on the old code, pass on the new
- [ ] Sandbox and security suites on macOS
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A tool reads a folder the allowlist misses | `process.unlisted` and the build `hint` name it; `processes.readable` adds it; the user guide lists what is bound |
| A `bin` parent exposes more than the tool (`~/.local`) | Read-only, hidden paths and covers still apply; it was all readable before |
| A link loop or a long chain | At most 40 hops per path, as the kernel allows |
| More binds slow a start | Fewer socket covers offset them; measured before and after |
| A hidden path inside an allowed folder | The hidden binds come after the allowlist, as before; tests check it |
