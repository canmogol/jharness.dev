# Spec 150 — Build tools run in a folder of the project

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

Every tool ran in the workspace root, so a project whose Go module lives in `api/` (with `go.mod` there) couldn't run `go vet`, `go test` or `go mod tidy`. The user: "The agent should be able to build a go application inside a folder in a project", and "this is not just for Go. The agent should be able to build any application inside a folder in a project. A project can have a go app in a folder, a python app in another folder, a nodejs app in a third folder."

A tool definition may now declare a top-level `"folder": {"description": "..."}`. Then every operation takes a `folder` field, the workspace folder it runs in: `api.tool("go", {op: "vet", folder: "api"})`. Each call names its own folder, so one session builds all the apps of a monorepo. Every shipped tool but gofmt declares it.

## Roadmap items

- Build tools run in a folder of the project: `folder` on every shipped tool but gofmt, so each app of a monorepo builds in its own folder (D-185, spec 150)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | The agent builds and tests a Go module in `api/` of my project | User, 2026-12-11 ("The agent should be able to build a go application inside a folder in a project.") |
| — | In one session the agent builds a Go app, a Python app and a Node.js app, each in its own folder | User, 2026-12-11 ("A project can have a go app in a folder, a python app in another folder, a nodejs app in a third folder.") |

## Design

| Piece | Behaviour |
| --- | --- |
| Definition | Top-level `"folder": {"description": "..."}` (description optional; no other key). A definition with it may not also name a field `folder`. Project definitions may declare it too: it adds no grant |
| Request | `folder`: an existing folder inside the workspace (symlinks followed, the real path must stay inside), not in `.git/` or `.jharness/`, not on the deny list, not starting with `-`. Left out (or `.`), the workspace root |
| Working folder | The process starts there, in the foreground and the background (`serves` ports unchanged) |
| Wrapper | Looked up in the folder, then each folder above it up to the root; `checksum` is relative to the folder the wrapper is in (`backend/gradlew` with `backend/gradle/wrapper/gradle-wrapper.properties`); pip's and pytest's `.venv` in that folder |
| Host checks | `npm-script` reads the folder's `package.json`; `pip-requirements` resolves the file in the folder; `yarn-plugins` checks every `.yarnrc.yml` from the folder up to the root (Yarn reads them all) |
| Folder fields | Relative to the working folder and inside it (Maven `module` with `folder`: `-pl core` in `backend/`) |
| Unchanged | Argv, environment (offline variables included), the OS sandbox's write grants (the workspace and the tool's caches), "always" rules (keyed on the operation and executable) |
| Shown | `api.tools()` has `folder: {type: "folder", description}`; the question and the reviewer's request say `go vet · packages ./... · in api/`; the detail has `folder`; `process.started` has `cwd` relative to the workspace (`.` for the root, absolute outside it) |
| Shipped | go, npm, pnpm, yarn, uv, pip, pytest, cargo, gradle, maven. gofmt keeps its `folder` field, the folder it checks: it is an argument, and gofmt needs no project file, so it stays in the root |
| Existing users | Seeded `~/.jharness/tools/` copies have no `folder` until updated: through spec 149's safe update of seeded copies, or `jharness tools reset NAME`. This spec adds no seeding logic |

Also: the built-in guide said tools are online "only through JHarness's egress proxy and `~/.jharness/network.rules`". The proxy also applies the project's `.jharness/network.rules`: every line when the project is trusted, only `deny` lines when not (`NetworkRules`, `Session.startProxy`). The guide now says so.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `ToolDefinition` accepts `"folder": {}` and `{"description": "..."}`, and refuses a non-object, an unknown key, a non-string description and a field named `folder` beside it, naming the key |
| AC-02 | go, npm, pnpm, yarn, uv, pip, pytest, cargo, gradle and maven declare `folder`, gofmt doesn't; `api.tools()` shows it; the system prompt's tools section and `api.d.ts` tell the model to use it for an app in a subfolder, within the 25,000-character prompt cap |
| AC-03 | A missing folder, a file, `..` or an absolute path outside, a symlink that leads outside, `.git` (also through a link), `.jharness`, a deny-listed folder, a value starting with `-` and a non-string are refused before approval; a tool without `folder` refuses the field |
| AC-04 | Argv is unchanged; the summary ends `· in api/`; the detail has `folder`; folder fields are relative to the working folder and refused outside it |
| AC-05 | Wrappers are found in the folder or above up to the root, the nearest first, with the checksum file beside the wrapper; a folder's `.venv/bin/pip` and `.venv/bin/pytest` are used |
| AC-06 | npm, pnpm and Yarn `run` scripts are checked against the folder's `package.json`; pip's requirements file is checked in the folder; each `.yarnrc.yml` from the folder to the root is checked |
| AC-07 | Foreground and background runs start in the folder, and `process.started` records `cwd` relative to the workspace |
| AC-08 | `BuildToolsTest` runs `go vet`, `go test` and `go mod tidy` in a module in `api/` (and `go vet` fails at the root), and `npm run` in `web/`, skipping cleanly when a tool isn't installed; CI's native Go case runs `go test` with `folder: "api"` and checks `cwd` |
| AC-09 | One workspace with `go/` (go.mod), `py/` (pyproject.toml) and `web/` (package.json): one `BuildOperations` runs go, pytest and npm, each in its own folder |
| AC-10 | The guide line and the docs say the proxy applies the general and the project's network rules (an untrusted project's only for `deny`); the user guide says a monorepo with several apps works this way; the tool definition reference documents `folder`; D-185, Q196 and the roadmap row |

## Out of scope

- Seeding or updating existing `~/.jharness/tools/` copies (spec 149).
- Narrowing the sandbox's write grant to the folder.
- A per-operation folder, or a default folder per project.
- Changing gofmt.

## Dependencies and assumptions

- Tool definitions (spec 028, D-066), Go (spec 059, D-092), more build tools (spec 118, D-152), background processes (spec 092), served ports (specs 093, 096).

## Open questions

None.
