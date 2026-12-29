# Plan 249 — Code checks for TypeScript

Spec: `spec.md` · Status: Building · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II, VI | Unchanged | Yes |
| III, IV, V | No behaviour changes. What only the engine, the process runner and the network code may do is checked more strictly than before | Yes |
| VII, VIII | No new action, question or event | Yes |
| IX | No package: the linter is Bun's own, the other checks are scripts and tests of ours | Yes |
| X | Each check has planted faults that it must find | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Rules, and what each file may do | `bunfig.toml`: `[lint]`, `[lint.rules]`, `[[lint.overrides]]` |
| The 22 planted ways, and needed permissions | `test/lint.test.ts`, which runs `bun lint` on files it writes under `work/` |
| Folder order, the worker, the local reviewer | `test/architecture.test.ts`; its rules that the linter takes over go |
| Unused exports | `scripts/unused.ts` with its list of reasons, and a test with planted ones |
| The page's fields | `test/web/pagefields.test.ts` with `test/support/contracts.ts` |
| CI | The `lint` job in `.github/workflows/ci.yml`; rows in `docs/testing/README.md` and `static-analysis.md` |

## What can go wrong

| Case | Answer |
| --- | --- |
| A new Bun version changes the default rules | Bun is pinned; the update shows it |
| An override replaces a rule's options instead of adding to them | An allowed file repeats the whole list without its part; AC-03 is tested in such a file too |
| Somebody disables a rule in a comment | Allowed only with a reason; for the rules on what a module may do not at all, which a test checks |
| A fix of a finding changes behaviour | Each fix of `src` is small and by itself; when in doubt the place gets a reason instead |
