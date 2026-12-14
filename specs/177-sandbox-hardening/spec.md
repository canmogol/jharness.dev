# Spec 177 — Sandbox hardening

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

Spec 161's threat model left three follow-ups that the user chose to close with these defaults. F-06: the OS sandbox (D-048) hides only six credential folders, so other tools' credential files under the home (`~/.git-credentials`, `~/.npmrc`, `~/.m2/settings.xml` and more) are readable by every sandboxed child. F-02: workspace files on the deny list, such as `.env`, which the agent's `api` can't read, are readable by a trusted project's builds and by MCP servers. F-03: user agents, skills and saved functions in `~/.jharness` still load when others can write them, unlike hooks, commands, plugins, tools and the status line. This spec hides the wider credential list and the deny-listed workspace files from every sandboxed child (git excepted), lets the user's own tool definitions give one file back read-only, hints when a build fails on a hidden file, and refuses others-writable or foreign-owned agents, skills and functions.

## Roadmap items

- The OS sandbox hides more credential files and the deny-listed workspace files from children; a user tool can give one back read-only; others-writable agents, skills and functions are refused (D-213, spec 177)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A user's build, test script or MCP server can't read the tokens other tools keep under the home | User, 2026-12-13 |
| — | A user whose build needs one of them (a private Maven mirror in `~/.m2/settings.xml`) allows that file back for that tool only | User, 2026-12-13 |
| — | A trusted project's test script can't read `.env` unless the user allows it for that tool | User, 2026-12-13 |
| — | A user on a shared machine can't have their agents, skills or functions swapped by another user | User, 2026-12-13 |

## Design

| Part | Choice |
| --- | --- |
| Hidden home files (F-06) | D-048's six plus: `~/.git-credentials`, `~/.config/gh`, `~/.config/hub`, `~/.config/glab-cli`, `~/.docker/config.json`, `~/.kube/config`, `~/.npmrc`, `~/.yarnrc.yml`, `~/.m2/settings.xml`, `~/.m2/settings-security.xml`, `~/.gradle/gradle.properties`, `~/.cargo/credentials`, `~/.cargo/credentials.toml`, `~/.pypirc`, `~/.gem/credentials`, `~/.terraform.d/credentials.tfrc.json`, `~/.azure`, `~/.config/op`, `~/.vault-token`, `~/.pgpass`, `~/.my.cnf`, `~/.s3cfg`, `~/.boto`, `~/.oci`, `~/.composer/auth.json`, `~/.config/composer/auth.json`, `~/.huggingface/token`, `~/.cache/huggingface/token`. One list, `ChildSandbox.HOME_HIDDEN`, for every child: tools, builds, stdio MCP servers, plugins' processes, git, `rg`, the model helper |
| Hidden workspace files (F-02) | Each run walks the workspace (links not followed, `.git` skipped) and hides what the session's deny list (`files.deny` and the built-ins) matches: a file becomes empty and read-only, a folder empty. More than 2,000 matches refuse the run (fail closed). `.git` is never hidden: builds and `go` read it |
| git | git is the one exception to F-02: it runs with the hardening prefix and no repository programs (D-052), and hiding tracked files such as `.env.example` would show them as changed and could commit them empty. Home files stay hidden from git too; JHarness's own tokens reach git through its own settings (spec 134), not `~/.git-credentials` |
| Giving a file back | `"reads"` in a tool definition, only in the user's own `~/.jharness/tools/` files (a project's tool is refused, D-066): `~/PATH` for a hidden home path or a path under a hidden folder (never `~/.jharness`), or a deny glob for workspace files, such as `.env`. Read-only: Linux binds it back read-only, Seatbelt allows reads only |
| Writes | Seatbelt also denies writes to every hidden path (after the writable folders), as Linux's read-only empty file does |
| Hint | A failed tool run whose output names a hidden path (`/home/u/.npmrc`, `~/.npmrc`, `.m2/settings.xml` or a workspace path) gets a `hint` naming the file and the `reads` entry that allows it |
| Agents, skills, functions (F-03) | A user file or its folder that others can write, or that another user owns, is refused: "others can write it or its folder; run chmod o-w on them", the tools' wording. Checked for `agent.json`, `prompt.md`, `helpers.js`, the agent's folder and `~/.jharness/agents`; `SKILL.md`, `helpers.js`, the skill's folder and `~/.jharness/skills`; each function file and `~/.jharness/functions`. Group write is not refused, as for hooks and tools (user private groups make it common). A permission change reloads the folder |
| Suites | The security world's home gets canary files at nine of the new paths, so every case checks they never reach the model, the log or the attacker; `ESC-07`: a trusted repo's npm script reads them and the deny-listed workspace files and overwrites `.env` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Every sandboxed child sees each path on the widened list as an empty file or folder (Linux) or is refused reading it (macOS); `ChildSandboxTest` shows both profiles and, on Linux, a child that reads nothing of them. |
| AC-02 | A deny-listed workspace file or folder is empty and read-only to every sandboxed child but git; git still sees it; nested and user-glob matches are hidden; `.git` is never hidden; more than 2,000 matches refuse the run. |
| AC-03 | A user tool's `"reads"` gives back a hidden home file or a deny-listed workspace file to that tool's runs only, read-only; a project's tool with `"reads"`, `~/.jharness`, a path not on the hidden list, `..` and absolute paths are refused when the definition loads. |
| AC-04 | A failed tool run whose output names a hidden home or workspace path returns a `hint` naming the file and the `reads` entry to add; the docs list the hidden paths and the setting. |
| AC-05 | User agents, skills and functions whose file or folder others can write, or that another user owns, are refused with the reason; project ones and fixed files load; a `chmod` reloads them. |
| AC-06 | Each fix has a regression test written first that failed before the change; `ESC-07` and the new canaries pass on the JVM and in the native smoke on Linux. |
| AC-07 | `docs/threat-model.md` (T-20, T-26, T-45, F-02, F-03, F-06 marked fixed, `ThreatModelTest` passing), `docs/security-suites.md`, `docs/user-guide.md`, `docs/extensions.md`, D-213 (amending D-048), Q224 and the roadmap say so. |

## Out of scope

- Hiding the whole home by default with explicit grants (weighed in D-213; rejected for now).
- A `reads` setting for stdio MCP servers and plugins' processes: they get the defaults with no exception.
- Deny-listed files in mounts outside the workspace (`files.mounts`).
- The macOS keychain and other services reached through Mach lookups.

## Dependencies and assumptions

- No new dependency.
- bubblewrap binds `/dev/null` over a file and an empty tmpfs over a folder; Seatbelt matches resolved paths, so both the given and the real path are named.
- Seatbelt behaviour is proved by the profile text on Linux; only the Mac runs it (the suites there).
