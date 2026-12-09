# Plan 118 — More build tools: pnpm, Yarn, uv, pip, pytest and Cargo

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- **Definitions.** `examples/.jharness/tools/{pnpm,yarn,uv,pip,pytest,cargo}.json`, packed as shipped defaults; `ToolDefinitions.DEFAULTS` names them. Existing users get them with `jharness tools reset NAME`, and the start names them once (spec 060).
- **Proxy.** pnpm, uv, pip and Cargo use the existing `npm` and `env` methods. `Proxy.YARN` sets the npm variables and `YARN_HTTP_PROXY`, `YARN_HTTPS_PROXY`; `ProcessRunner.ENV_NAMES` allows those two; `ToolDefinition.ENV_DENIED` refuses them, `PIP_PROXY` and `CARGO_HTTP_PROXY` in a definition.
- **Wrappers.** `ToolDefinition.wrapperFile`: up to four `/`-separated segments, each `[A-Za-z0-9._][A-Za-z0-9._+-]{0,63}`, none `.` or `..`. `BuildOperations.wrapper` already resolves it inside the workspace and refuses links out and non-executables.
- **Multi-call binaries.** `Executables.resolve`: when the resolved file's name doesn't contain the tool's name and the `PATH` entry is a link (rustup's `cargo`), `Executable.launchPath()` is the link; `verify()` also checks the link still resolves to the pinned file; a link folder others can write is skipped. `ProcessRunner` starts `launchPath()`.
- **Project files.** `ProjectChecks.pipRequirements` (joined continuation lines, comments stripped, each line a requirement by name) and `ProjectChecks.yarnPlugins`; `ToolDefinition` gains the `checks` key (`yarn-plugins`) and the `pip-requirements` field check. `make` and `gmake` join `ToolDefinition.REFUSED`. CI lists the skipped real-tool cases with their reasons.
- **Prompt.** `SystemPrompt.tools` stops after the reason when it ends with "was not found on PATH outside the workspace".
- **CI.** The Linux job installs pnpm 10.34.9 and Yarn 1.22.22 with npm (before the npm folders lose their write bit) and uv 0.13.13 and pytest 9.2.0 with pipx into the home (the image's `/opt/pipx_bin` setup left them skipped); the runner image has pip and Cargo. The image's Maven and Gradle lose their write bit for others, so their sandbox cases run too. The Linux job runs the pnpm cases a second time with pnpm 12.26.0. The macOS job installs Homebrew's node and Yarn, pnpm 12.26.0 (pinned), uv and pytest with pipx into the home, and Rust's stable toolchain through rustup in `~/.cargo`, so the same cases run there (user, 2026-12-09). A step lists every skipped real-tool case with its reason; only `mavenInstallWithParameters` (a plugin not in `~/.m2`) remains.
- **Tests.** `ExecutablesTest.aMultiCallBinaryStartsThroughItsLink`; `MoreBuildToolsTest` (argv, refused values, environment, offline, wrappers, proxy variables, the shipped list); `BuildToolsTest` with the real tools; `SystemPromptTest.toolsThatArentInstalledGetOneLine`; the shipped-tool lists in `ToolDefinitionTest`, `ToolApiTest` and `ToolsFlowTest`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | Data files and small general changes; the tools are the user's own installs | Yes |
| II Host owns side effects | Runs only through `api.tool`, asked as a build | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Typed argv from checked fields through `ProcessRunner`. None of the six is a shell or command runner; `uv test` and `pnpm/yarn test` run the project's own test command, as `npm test` does. Workspace executables only as wrappers named by the user's own files (`.venv/bin/pip`, `.venv/bin/pytest`), which Article IV allows. make fails this row (a command runner) and is left out | Yes |
| V Proxy | `npm`, `yarn` and `env` methods to the egress proxy; pytest has none; the OS sandbox gives no other way out; definitions can't set the proxy variables | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | No shipped allow rules; no install scripts, no downloaded package managers, Pythons or toolchains; trusted projects only | Yes |
| VIII Events | The existing `api.call`, permission and process events | Yes |
| IX Native first | No dependency; definitions load through the existing resource glob | Yes |
| X Tested | `MoreBuildToolsTest`, `BuildToolsTest`, `SystemPromptTest` | Yes |
| XI Spec first | Every task traces to an AC | Yes |

## Checks

- [x] `mvn -o verify` on Linux
- [x] Real pnpm and Yarn in the sandbox on Linux
- [x] uv, pip, pytest and Cargo in CI
- [x] macOS: the definitions on a Mac with the tools installed (pnpm 12.26.0, Homebrew yarn, uv, pytest, rustup; 38 of 38 build tool cases, full verify 2,012 tests)

## Risks

| Risk | Response |
| --- | --- |
| A field value turns into a flag | Patterns refuse a leading `-`; argv only |
| A tool downloads and runs another version of itself or a toolchain | `manage-package-manager-versions=false`, `COREPACK_ENABLE_NETWORK=0`, `YARN_IGNORE_PATH=1`, `UV_PYTHON_DOWNLOADS=never`, `RUSTUP_AUTO_INSTALL=0`; the home is read-only besides the caches |
| Installs run a dependency's code | `--ignore-scripts`, the Yarn variables, pip `--only-binary=:all:` |
| Project files turn the flags off (`.npmrc`, `pnpm-workspace.yaml`, `.pnpmfile.cjs`, `.yarnrc(.yml)`, plugins, requirements options, `pip.conf`, `uv.toml`, `.cargo/config.toml`) | Command-line flags where the file beats a variable; the requirements and plugins checks; a real-tool test per file |
| Yarn Berry refuses classic flags and settings | No `--ignore-scripts` on argv; `--frozen-lockfile` is a deprecated alias Berry still takes; no `YARN_OFFLINE` or `YARN_DISABLE_SELF_UPDATE_CHECK` (Berry stops at unknown settings); checked with Yarn 4.19.0 |
| Git dependencies run the git command | Cargo: `CARGO_NET_GIT_FETCH_WITH_CLI=false`. npm-family and uv git dependencies run git inside the sandbox, through the proxy only, as npm already does |
