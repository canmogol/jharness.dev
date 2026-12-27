# Plan 243 — Colors in the rest of the slash commands

Spec: `spec.md` · Status: Draft · Created: 2026-12-27

## Approach

- `src/events/pieces.ts` (new): a line in pieces, each plain or with one of `Styler`'s roles, and the line's words. It lives there because `src/lsp` and `src/agent` describe their own state and may not import `src/cli`.
- `LanguageServers.describe`, `Checks.describe` and `ReviewerStatus.lines` give pieces instead of strings. Their words don't change.
- `commandstyle.ts` paints pieces (`pieces`), each escaped by itself, which gives the same text as escaping the whole line. `Commands` builds the lines of `/network`, `/plugins`, `/processes` and `/view` from pieces too.
- `table` takes a function that paints a cell once it is cut and padded, so widths can't change.
- `networkrules.ts` says which of its lines count (`linesCount`, `defaultFrom`); `decide` and `/network` both ask it.
- `AboveWriter` wraps colored lines by their visible width already (spec 186).

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One program and its engine | No process or runtime | Yes |
| II Host owns side effects | Terminal output only | Yes |
| III Untrusted | No change to the engine's lock or limits | Yes |
| IV No shell | No process | Yes |
| V Proxy | No connection; the rules are only shown | Yes |
| VI Strings | No change between host and engine | Yes |
| VII Safe by default | No approval, trust or secret change; printed text is still escaped | Yes |
| VIII Events | No new action | Yes |
| IX Bun alone | No package | Yes |
| X Tested | Hostile names in each command that prints them: escaped, and without a state's color | Yes |
| XI Spec first | Every task names its AC | Yes |

## Design

| Piece | Where |
| --- | --- |
| Pieces | `src/events/pieces.ts`, `src/cli/commandstyle.ts` |
| Lines | `src/agent/checks.ts`, `src/lsp/languageservers.ts`, `src/cli/reviewerstatus.ts`, `src/cli/commands.ts` |
| Cells | `src/cli/table.ts` |
| Tests | `test/cli/commandcolors.test.ts`; `test/cli/commandwords.test.ts` with golden files written by the code from before this spec; the tests and the comparison that read the described lines take their words |
| Docs | `docs/user-guide.md`, `product/architecture.md`, `product/roadmap.md` |

## Checks

- [x] `bun check`, `./build.sh`
- [x] The affected test files
- [x] The seven commands in tmux, dark and light theme, and their words against the build from `master`
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A word changes by accident | The new tests compare colored and plain runs; the plain run is compared with the build from `master` |
| Too much color, so nothing stands out | Only states, names and labels have one; a count of 0 is dim |
| The default theme's code and warning are both yellow | A warning is a sentence or a word that says so itself |
