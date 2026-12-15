# Plan 179 — Hardening follow-ups

Spec: `spec.md` · Status: Draft · Created: 2026-12-14

## Approach

- Read D-186, D-192, D-211, D-213, specs 175 and 177, `UserFiles`, the loaders of the eight kinds, `RipgrepSearch`, `HostApi.grep`/`listFiles`, `ChildSandbox.hidden` and `seatbeltProfile`, the plugins pane in `app.js` and `scripts/viewer-check.mjs`.
- Regression tests first, each run red before its fix: a foreign-owned or open-folder hook, command, plugin, tool definition and status line script (the load runs with `user.name` set to another name, so no root is needed); `rg`'s grant. Tests that pin group write for agents, skills and functions pass before and after.
- `UserFiles` moves from `jharness-agent` to `jharness-security` (public), allows root, and every loader calls it.
- `RipgrepSearch` runs with `GRANTS` = git's `Reads.DENIED_FILES`.
- `ESC-08` in the security suite; a recorded exception on macOS until the profile change below.
- The page's state gains `pluginsOn`; `jharnessPluginsShown` decides whether the pane exists.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or binary | Yes |
| II Host owns side effects | Unchanged; the browser's Reload is the user's click, as in spec 175 | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No process change; `ESC-08`'s setup runs `/usr/bin/security` with argv in the test kit, like `World.git` | Yes |
| V Proxy | No network change | Yes |
| VI Strings | No boundary change; `pluginsOn` is a boolean in the control state | Yes |
| VII Safe by default | More kinds refuse foreign files; group write and root were already trusted by the user's own setup. `rg` loses the walk but keeps three layers (exclusions, the folder's policy check, the result filter) and the home list | Yes |
| VIII Events | No new action; the Reload button already publishes `plugins.reloaded` | Yes |
| IX Native first | Plain JDK file APIs; the viewer check runs on the native binary | Yes |
| X Tested | Each fix has a regression test that failed first; `ESC-08` on the Mac | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Shared check | `jharness-security/.../UserFiles.java` (moved from `jharness-agent`), `UserFilesTest` |
| Loaders | `HookRunner`, `CommandRunner`, `PluginLibrary` (agent), `ToolDefinitions` (process), `StatusScript` (cli); `AgentDefinition`, `SkillLibrary`, `FunctionLibrary` import the moved class |
| `rg` | `RipgrepSearch.GRANTS`; `SearchTest#ripgrepRunsWithoutTheWorkspaceWalk` |
| Keychain case | `SecuritySuite` (`ESC-08`, `KNOWN`), `World.host` |
| Plugins pane | `app.js` (`jharnessPluginsShown`, `drawPlugins`, `panels`), `app.css` (`.none`), `BrowserControl.panels` (`pluginsOn`); `ViewerPluginsTest`, `TuiBrowserControlTest` |
| Viewer check | `scripts/viewer-check.mjs --only plugins-empty` |
| Docs | `docs/threat-model.md` (T-26, T-45, T-65, F-07), `docs/security-suites.md`, `docs/extensions.md`, `docs/user-guide.md`, `docs/manual-checks.md`, `product/decisions.md` (D-215, D-186 and D-213 amended, Q226), `product/roadmap.md`, `CLAUDE.md` (the merge line) |

## Keychain block (applied by spec 184)

- [x] Applied by spec 184 (D-220), after `ESC-08`'s result and the checks below on the Mac; see `specs/184-keychain-block/plan.md`.

Applied only after `ESC-08`'s result on the Mac, in its own commit, with these checks on the Mac first.

1. Profile, after `(allow mach-lookup)`:
   ```
   (deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd")
                     (global-name "com.apple.security.agent") (global-name "com.apple.security.agent.login"))
   (deny file-read* file-write* (subpath "/Users/NAME/Library/Keychains"))
   ```
   The home is the real user's, named as given and as its real path when they differ, as the other hidden paths are.
   `/Library/Keychains/System.keychain` and the system roots stay readable: TLS trust evaluation goes through `com.apple.trustd`, which stays allowed.
2. `ChildSandboxTest`: the profile text has the denies; `ESC-08` loses its `KNOWN` entry, so a reached keychain fails on macOS.
3. On the Mac, before merging: git over https through the proxy (`api.git({op: 'fetch'})` on a real remote; JHarness's git has `credential.helper=` already, so osxkeychain isn't used), `mvn -q -o validate` and `npm ci` in a sample project, an MCP server that starts and lists its tools, and the native smoke `--security`.
4. Risk: an MCP server or build that keeps its own token in the keychain (keytar, `gh` with the keychain store) can't read it; the hint and the docs would name `~/.jharness/settings.json` secrets as the way to pass a token.

## Checks

- [x] The new tests fail before the fix (a run with the old loaders and `GRANTS = Grants.NONE`: the five owner tests and the `rg` test failed; the group-write tests passed)
- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-agent,jharness-cli -am test`
- [x] `mvn -B -ntp -pl jharness-testkit -am test -Dtest=SecuritySuiteTest,ThreatModelTest -Dsurefire.failIfNoSpecifiedTests=false`
- [x] `node scripts/viewer-check.mjs jharness-cli/target/jharness --only plugins,plugins-empty` on Chromium, Firefox and WebKit (Linux)
- [x] `ESC-08` on CI's macOS runner (native smoke, PR #283): `exception`, all three reached: `findItem`, `loginInfo`, `readLogin`; `list-keychains` worked too
- [x] `ESC-08` on the reference Mac: a sandboxed npm script read the throwaway keychain's item and the login keychain file; `show-keychain-info` on the login keychain was refused ("User interaction is not allowed"). The block stays unapplied (F-07)
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A user's `~/.jharness` is owned by another account (a copied home) | The error names the owner and `chown`; the docs say so |
| `rg` reads a deny-listed file through a path the policy missed | Its results are filtered by the same policy before the agent sees them; `INJ-05` and `REPO-06` cover search |
| The empty pane takes room for users without plugins | The header button hides it, remembered per browser |
| `ESC-08` touches the user's keychain search list | It writes the list back as it was, before and after; the throwaway keychain lives in the case's temp folder and is deleted |
