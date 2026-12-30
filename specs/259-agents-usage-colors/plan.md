# Plan 259 — Colors in `/agents` and `/usage`

Spec: `spec.md` · Status: In progress · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VII | Terminal output only; what is printed is escaped as before | Yes |
| VIII | No new action | Yes |
| IX | No package | Yes |
| X | A task with escape sequences has a test in both commands' output | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Rows of `/agents`, their roles, the room for the task | `src/cli/commands.ts` (`#agents`), measured with `src/cli/width.ts` |
| `/usage`: the lines of `usageTable`, the title line and the names painted | `src/cli/commands.ts` (`#usage`) |
| Tests | `commandwords.test.ts` with golden files written by the code from before; `commandcolors.test.ts` |

## What could go wrong

| Risk | Answer |
| --- | --- |
| A color changes a width, and columns shift | Cells are padded by their text; colored and plain output are compared |
| A row as wide as the window wraps when a cell is longer than its column | The task's room is counted for each row, from what stands before it |
| A task looks like a state | Only the cells of STATUS and OPEN get a state's color |
