# Spec 149 — Add and remove packages through the build tools

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

The shipped npm, pnpm, Yarn, uv and Cargo definitions get `add` and `remove` operations, so the agent adds or removes a dependency with the tool instead of writing `package.json`, `pyproject.toml` or `Cargo.toml` by hand. The package name and version are checked fields; nothing but a registry package can be named, and no package's code runs. There is still no `npx`. Existing users get the new operations: a start replaces each tool file they never edited, and names each edited one with the command that adds them.

## Roadmap items

- Build tools: `add` and `remove` packages in npm, pnpm, Yarn, uv and Cargo with checked names and versions, no package code run and still no `npx`; unedited shipped tool files update at the start, `jharness tools update NAME` for edited ones (D-184, spec 149)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | As the agent, I add a dependency with the build tool, not by writing the manifest | A user's agent, 2026-12-11: "npm works and registry.npmjs.org is reachable. But install can't take package names and there's no npx, so the subagent has to write package.json by hand." |
| — | As a user who started JHarness before, I get new shipped operations without losing my edits | User, 2026-12-11 (agreed design) |

## Operations

| Tool | `add` | `remove` |
| --- | --- | --- |
| npm | `install --ignore-scripts [--save-dev] PKG[@VER]` | `uninstall --ignore-scripts PKG` |
| pnpm | `add --ignore-scripts --ignore-pnpmfile [--save-dev] PKG[@VER]` | `remove --config.ignore-scripts=true --config.ignore-pnpmfile=true PKG` |
| Yarn | `add --mode=skip-build [--dev] PKG[@VER]` | `remove --mode=skip-build PKG` |
| uv | `add --no-sync --no-build [--dev] PKG[SPEC]` | `remove --no-sync --no-build [--dev] PKG` |
| Cargo | `add [-p MEMBER] [--dev] CRATE[@VER]` | `remove [-p MEMBER] [--dev] CRATE` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `package` (Cargo: `crate`, since `package` already names the workspace member) is required and matches the ecosystem's names: npm, pnpm, Yarn an optional `@scope/` and a lower-case URL-safe name of at most 214 characters, not starting with `.` or `_`; uv a PEP 508 name; Cargo a crate name. Names ending in an archive extension are refused. |
| AC-02 | `version` is optional: npm, pnpm, Yarn a semver version or range or a lower-case dist-tag; uv up to four PEP 440 specifiers, each with its operator; Cargo up to four version requirements. `-x`, `../x`, `file:x`, `link:`, `workspace:`, `npm:`, `git+https://…`, `http://…`, tarballs and over-long values are refused for both fields. |
| AC-03 | The package and version reach the tool as one argument (`zod@^3`, `requests>=2,<3`, `serde@^1`) after the fixed options; `dev` adds `--save-dev` or `--dev`; `remove` takes `package` only (uv and Cargo also `dev`). |
| AC-04 | No shipped tool runs a package: no `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `uvx`, `uv tool run` or `cargo install`; npm, pnpm and Yarn add and remove without install scripts, uv only locks, Cargo builds nothing. |
| AC-05 | The approval question names the operation, the joined package argument and the other fields: `npm add zod@^3 · dev`. A tool run asks once; the reviewer's rule checks don't ask again for the tool's own manifest change. |
| AC-06 | At the start, a file in `~/.jharness/tools/` whose SHA-256 is one an earlier JHarness shipped is replaced with this version's and named once with its new operations; an edited file is never rewritten and is named once per shipped version with the operations it lacks and `jharness tools update NAME`. `tools.updates` carries `updated`. Every shipped file's hash is listed (a test fails otherwise). |
| AC-07 | `jharness tools update [NAME]` writes the shipped file over a missing or unedited one, and otherwise adds the shipped operations the file lacks with the fields they use that it lacks, keeping every other key; a field of another type, a turned-off tool or a result that doesn't load leaves the file and says why. |
| AC-08 | Real runs: npm, pnpm (10 and 12) and Yarn add a package and a dev package from a registry the test serves through the proxy and remove one, and no package script runs; uv adds and removes from a folder of wheels without creating `.venv`, and refuses a package that has only a source archive without building it. Each skips when its tool isn't installed. |
| AC-09 | When a tool with `add` and `remove` can run, the system prompt's tools section says to use them rather than edit the manifest; the prompt stays under 25,000 characters. |
| AC-10 | The user guide, the tool definition reference, D-184, Q195 and the roadmap describe the operations, the patterns, the update and why there is still no `npx`. |

## Out of scope

- `npx`, `exec`, `dlx`, `uvx`, `uv tool run`, `cargo install` (D-009).
- Git, URL, path, workspace or alias dependencies.
- pip, Maven, Gradle and Go dependency edits.
- Merging edited tool files without the user's command.

## Dependencies and assumptions

- Tool definitions (D-066, D-067, spec 028), typed fields (D-061), update notices (D-093, spec 060), more build tools (spec 118).

## Open questions

None.
