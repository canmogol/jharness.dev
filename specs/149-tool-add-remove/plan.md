# Plan 149 — Add and remove packages through the build tools

Spec: `spec.md` · Status: Draft · Created: 2026-12-11

## Approach

- Definitions: `add` and `remove` in `examples/.jharness/tools/{npm,pnpm,yarn,uv,cargo}.json` with `package` (Cargo `crate`), `version` and `dev` fields. The format already joins placeholders in one argument: `"{package}{version}"` with the version's `"args": ["@{}"]`; patterns use lookaheads to refuse archive endings. No format change.
- Summary: `BuildOperations.summary` shows an argument built from two or more fields as the tool gets it, then the remaining fields.
- Update: `tools-shipped.txt` (resource, in the native image) lists `name sha256` for every file shipped on `master`. `ToolDefinitions.updates` replaces a file matching an earlier hash, reports it in `updated` with its new operations, and names edited files with the operations they lack. `ToolDefinitions.update` merges the lacking operations and their fields, validates, writes atomically (0600). `jharness tools update [NAME]` calls it.
- Prompt: one line in `SystemPrompt.tools` when an available tool has `add` and `remove`.
- Rule checks: unchanged; they look only at file writes, git and MCP, so a tool run asks once (checked, documented).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency; one text resource added to the native metadata | Yes |
| II Host owns side effects | Tool runs go through `BuildOperations` and `ProcessRunner`; the update writes only `~/.jharness/tools/` files that match a shipped hash, or on the user's command | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | Typed fields, fixed argv slots; no package runner (`npx`, `dlx`, `uvx`, `cargo install`) | Yes |
| V Proxy | Packages come from the registry through the proxy; URLs and git specs are refused | Yes |
| VI Strings | `api.tool` unchanged | Yes |
| VII Safe by default | Each run needs a trusted project and approval; install scripts off; uv builds nothing; edited tool files are never rewritten silently | Yes |
| VIII Events | Tool runs emit as before; `tools.updates` gains `updated` | Yes |
| IX Native first | Resource glob added; native build and the TUI and viewer checks on the binary | Yes |
| X Tested | `AddRemoveTest`, `ToolDefinitionTest`, `BuildToolsTest`, `ToolsFlowTest`, `SystemPromptTest` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Definitions | `examples/.jharness/tools/{npm,pnpm,yarn,uv,cargo}.json` |
| Hashes | `jharness-process/src/main/resources/dev/jharness/process/tools-shipped.txt`, `reachability-metadata.json` |
| Code | `ToolDefinitions.java`, `BuildOperations.java` (summary), `ToolsCommand.java`, `Session.java`, `SystemPrompt.java` |
| Tests | `AddRemoveTest`, `ToolDefinitionTest`, `BuildToolsTest` (+ `TestProxy` routes), `ToolsFlowTest`, `SystemPromptTest` |
| Docs | `docs/user-guide.md`, `docs/extensions.md`, `guide.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify -DskipNative`
- [x] Native build; `tui-tmux-check.py` and `viewer-check.mjs` on it
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A name a tool reads as a path or tarball | Patterns allow no `/` (but the scope), `:`, `#` or archive endings; tests list hostile values |
| pnpm `remove` refuses `--ignore-scripts` | `--config.ignore-scripts=true` and `--config.ignore-pnpmfile=true`; checked with pnpm 10 and 12 |
| uv builds source archives while locking | `--no-build`; a test with a source-only package that would write a marker |
| A definition change without its hash breaks the next update | `everyShippedFileIsListedAsShipped` fails until the line is added |
| Cargo isn't installed here | Argument tests only; CI's existing Cargo cases still run |
