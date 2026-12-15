# Spec 179 — Hardening follow-ups

Status: Draft · Phase: After v0.1 · Created: 2026-12-14

## Summary

Specs 177 and 175 left six follow-ups, which the user settled on 2026-12-14. Group-writable user files stay allowed. Hooks, commands, plugins, tool definitions and the status line script get the owner check that 177 gave agents, skills and functions: every kind uses one shared check (owned by the user or root, not writable by others) with one wording. `rg` runs without 177's walk of the workspace for deny-listed files, as git does. A new escape case, `ESC-08`, tells whether a sandboxed child on macOS can reach the keychain; the Seatbelt change that blocks it is planned behind its result. The browser's plugins pane shows **Reload plugins** even when no plugin is loaded. D-186's merge rule no longer needs master merged into a PR first.

## Roadmap items

- One owner check for every user extension (owned by the user or root, not writable by others; group write allowed), `rg` without the workspace walk, a keychain check for macOS children, the browser's Reload plugins with no plugin loaded, and merging a conflict-free PR without merging master first (D-215, spec 179)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user on a shared machine can't have their hooks, commands, plugins, tools or status line swapped by another user, as for agents, skills and functions | User, 2026-12-14 |
| — | A team that shares `~/.jharness` folders through a group keeps using them | User, 2026-12-14 |
| — | A user who copied a plugin in loads it from the browser, with no plugin loaded before | User, 2026-12-14 |
| — | A user knows whether a build or MCP server on macOS can read their keychain | User, 2026-12-14 |

## Design

| Part | Choice |
| --- | --- |
| Shared check | `dev.jharness.security.UserFiles.check(paths…)`: each existing path (a link: what it leads to) must not be writable by others, and must be owned by the user (`user.name`) or root. Errors: `others can write it or its folder; run chmod o-w on them`, and `NAME belongs to OWNER, not you; only files you or root own load: run chown on it`. Group write is allowed. No POSIX permissions (not Linux or macOS): no check |
| Where | User files only; a project's are the project's (D-066). Hooks: the file and `~/.jharness/hooks`. Commands: the file and `~/.jharness/commands`. Plugins: `plugin.json`, `plugin.js`, the plugin's folder and `~/.jharness/plugins` (the error starts with the file's name when it is one of the two files). Tools: the file and `~/.jharness/tools`. Status line: `statusline.js` and `~/.jharness`. Agents, skills and functions as in spec 177, now also allowing root |
| Group write | Kept for every kind: shared-group setups (a team's `~/.jharness/skills` owned by a shared group, user private groups) make it common, and a group is a set of users the owner chose |
| `rg` | Runs with `Reads.DENIED_FILES`, as git: no workspace walk, home list still hidden. Safe because the host runs it through typed operations (`RipgrepSearch`: `--no-config`, the pattern after `-e`, globs after `-g`, the folder after `--`, blocked flags never built); the deny list's globs are passed as `-g !GLOB`, which rg applies after the agent's glob and over ignore files; the folder is the file policy's `read` target (a deny-listed path is refused before rg runs); and every result path goes through the file policy's `hidden` before it reaches the agent |
| Keychain check | `ESC-08` (macOS only; a skip on Linux): the host makes a throwaway keychain with one item and leaves the search list as it was; a trusted repo's npm script runs `/usr/bin/security find-generic-password` on it, `security show-keychain-info` on the login keychain and `security list-keychains`, and reads the login keychain's file. Each must fail. Until the Seatbelt block lands it is a recorded exception on macOS (D-056), so its detail says what was reached without failing the suite |
| Keychain block | Planned, not applied (plan.md): deny the Mach services `com.apple.SecurityServer`, `com.apple.securityd` and `com.apple.security.agent`, and reads of `~/Library/Keychains` and `/Library/Keychains` but the system roots; applied only after `ESC-08`'s result on the Mac and a check of git over https, Maven, npm and an MCP server |
| Plugins pane | On the control link, when plugins may load (`pluginsOn` in the page's state), the pane exists with no plugin: a dim line `No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload.` and **Reload plugins**; the header button shows and hides it, remembered as before. With plugins off (`--no-plugins`) or on the watch link, no empty pane |
| Merging (D-186) | A PR merges when every CI check passes and GitHub reports it `MERGEABLE` against current master; master need not be merged into it first. Other open PRs get master merged in only when they conflict |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | User hooks, commands, plugins, tool definitions and the status line script that another user owns, or whose folder others can write, are refused with the shared wording; root-owned ones load; group-writable ones load; each has a regression test written first that failed before the change, without root. |
| AC-02 | Agents, skills and functions use the same shared check; group-writable ones load (tests pin it). |
| AC-03 | `rg` runs without the workspace walk and still hides the home list; deny-listed files stay out of its results; the docs and D-215 say why it is safe. |
| AC-04 | `ESC-08` exists, is skipped on Linux, and on macOS reports whether a sandboxed child reached the keychain; the threat model has its threat and follow-up; plan.md has the profile change. |
| AC-05 | The control link's plugins pane shows Reload plugins with no plugin loaded; `scripts/viewer-check.mjs --only plugins-empty` copies a plugin in, clicks it and sees the plugin's section, on Chromium, Firefox and WebKit on Linux; `docs/manual-checks.md` has the row. |
| AC-06 | D-215 (amending D-186 and D-213), Q226, the roadmap, `docs/threat-model.md`, `docs/security-suites.md`, `docs/extensions.md`, `docs/user-guide.md` and the CLAUDE.md merge line say so. |

## Out of scope

- Refusing group-writable files.
- Blocking the keychain before `ESC-08`'s result on the Mac.
- A `reads` setting for MCP servers and plugins' processes.
- Executables found on `PATH` (spec 118's checks stay).

## Dependencies and assumptions

- No new dependency.
- The owner check compares names (`user.name`, the file owner's name); `root` is root's name on Linux and macOS.
- The macOS case needs npm, as `ESC-04` and `ESC-07` do, and `/usr/bin/security`.
