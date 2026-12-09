# Spec 118 — More build tools: pnpm, Yarn, uv, pip, pytest and Cargo

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

Six more shipped tool definitions, like the Go tool (spec 059): pnpm, Yarn, uv, pip, pytest and Cargo. None runs install scripts, none downloads a package manager, a Python or a toolchain, and each keeps its cache under `~/.cache`. pip and pytest use the project's `.venv` when it has one. Two small general changes: a `yarn` proxy method, and wrappers in a folder below the project root. make and Docker are not shipped (see Out of scope). Decision D-152.

## Roadmap items

- More build tools: pnpm, yarn, Python (uv, pip, pytest), Cargo, make, Docker

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent installs, tests and runs scripts in my pnpm or Yarn project, as it does with npm | Roadmap |
| — | The agent syncs and tests my Python project with uv, or pip and pytest | Roadmap |
| — | The agent builds and tests my Rust crate with Cargo | Roadmap |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `pnpm.json`: `install` (always `--ignore-scripts`; `frozen` → `--frozen-lockfile`, `prod` → `--prod`), `test`, `run` (a `package.json` script), `dev` (serves 5173–5199). `yarn.json`: `install` (`frozen`), `test`, `run`, `dev`. No `dlx`, `exec`, `add` or `publish`. Values that start with `-` and unknown scripts are refused. |
| AC-02 | pnpm (10 to 12) gets the proxy through a `pnpm` method (the npm variables for pnpm 10, `pnpm_config_` ones for pnpm 11 and later, and an owner-only `XDG_RUNTIME_DIR` for its store lock); Yarn through a new `yarn` method (the npm variables for classic, `YARN_HTTP_PROXY` and `YARN_HTTPS_PROXY` for Berry). No install scripts (Yarn: `YARN_IGNORE_SCRIPTS`, `YARN_ENABLE_SCRIPTS=false`), no package manager downloads (pnpm `manage-package-manager-versions=false`, `COREPACK_ENABLE_NETWORK=0`), and a project's `yarnPath` never runs (`YARN_IGNORE_PATH=1`). Caches in `~/.cache/pnpm` and `~/.cache/yarn`; offline variables for both. Definitions may not set `YARN_HTTP_PROXY`, `YARN_HTTPS_PROXY`, `PIP_PROXY` or `CARGO_HTTP_PROXY`. |
| AC-03 | `uv.json`: `sync` (`locked`, `noDev`), `lock`, `venv`, `test` (`uv run pytest` with `tests`, `keyword` → `-k`, `exitFirst` → `-x`), `version`; `UV_PYTHON_DOWNLOADS=never`, cache `~/.cache/uv`, `UV_OFFLINE` offline. `pip.json`: `install` (`-r` a requirements file in the project, default `requirements.txt`, always `--only-binary=:all:`), `list`, `check`, `version`; `PIP_REQUIRE_VIRTUALENV=1`, cache `~/.cache/pip`, `PIP_NO_INDEX` offline. `pytest.json`: `test` (`tests`, `keyword`, `exitFirst`), `version`; `-p no:cacheprovider`; no network. |
| AC-04 | pip and pytest run `.venv/bin/pip` and `.venv/bin/pytest` when the project has them (wrappers), otherwise the ones on `PATH`. A wrapper may sit up to three folders below the project root, never with `.` or `..` segments, and only in the user's own definitions. |
| AC-05 | `cargo.json`: `build`, `check`, `test` (`filter`), `clippy`, `fmt-check`, `fetch`, `version`; `package` (`-p`), `release`, `locked`. `CARGO_HOME=~/.cache/cargo` (writable), `CARGO_NET_GIT_FETCH_WITH_CLI=false`, `RUSTUP_AUTO_INSTALL=0`, `CARGO_NET_OFFLINE` offline. No `run`, `install`, `publish` or `login`. rustup's `cargo` (a link to `rustup`) starts through its `PATH` link, whose folder others may not write and which must still point at the pinned file. |
| AC-06 | make and Docker are not shipped; `make` and `gmake` are refused executables, so no definition (the user's own included) may name them. The spec, D-152, the user guide and the extensions docs say why. |
| AC-07 | The system prompt gives a tool whose program isn't installed one line (name and reason); installed tools keep their operations and fields. With every shipped tool installed, the tools section stays under 9,000 characters. |
| AC-08 | Tests: argv, refused values, environment and offline for each tool; wrapper paths; real pnpm, Yarn, uv, pip, pytest and Cargo in the sandbox where installed (install scripts and `yarnPath` don't run, the network is only the proxy, uv downloads no Python, pip refuses to install outside a virtual environment, pytest has no network, Cargo builds and tests). CI's Linux job installs pnpm, Yarn, uv and pytest. |
| AC-10 | Project files can't make an install run code. pnpm: `--ignore-pnpmfile`, and `--config.manage-package-manager-versions=false` on the command line (the project's `.npmrc` and `pnpm-workspace.yaml` beat the variable). Yarn: `install --mode=skip-build` (Berry runs the project's own install scripts otherwise); no settings Berry rejects; a `checks: ["yarn-plugins"]` definition key refuses a `.yarnrc.yml` that loads plugins. pip: a `pip-requirements` field check refuses a requirements file with anything but requirements by name, and `PIP_ONLY_BINARY=:all:` beats a project `pip.conf`. uv's variables beat `uv.toml`; Cargo's beat `.cargo/config.toml`. Each has a test with the real tool, failing first where it was open. |
| AC-09 | Docs: user guide, extensions, README, the agent's guide, `examples/network.rules`; D-152, Q163, roadmap. |

## Out of scope

- **Docker.** A Docker daemon socket is root-equivalent: a container can mount `/` as root outside the OS sandbox, and the daemon's traffic skips the egress proxy. Deferred until a rootless design through `ProcessRunner` and the proxy exists (D-152, Rejected).
- **make.** Every recipe line runs through `/bin/sh -c`: make is a command runner, which constitution Article IV forbids a definition to name. Not shipped, and refused as an executable (D-152).
- `pip install -e .` and source distributions; `uv run` of other commands, `pnpm dlx`, `yarn dlx`, `cargo run`, `cargo install`.
- The user's own pnpm store, Yarn cache and `~/.cargo` (not writable by tools).
- Native checks of the new tools in CI's native step (the JVM tests run them; the definitions are data and use no new native code).

## Dependencies and assumptions

- Specs 013, 028, 059 and 092; D-066, D-092.
- pnpm 9.7 or later for `manage-package-manager-versions`; Yarn 1.22 for `YARN_IGNORE_PATH`; rustup 1.28.2 or later for `RUSTUP_AUTO_INSTALL` (older rustup can't install either, since `~/.rustup` is read-only in the sandbox); pip 22.3 or later.
- Checked locally with pnpm 10.34.9 and Yarn 1.22.22; uv, pip, pytest and Cargo in CI.

## Open questions

None. The user chose on 2026-12-09: refuse `make` and `gmake`; separate caches under `~/.cache`; pytest with no network.
