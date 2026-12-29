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
| What each file imports and exports | `scripts/modules.ts`: a rule of our own in `bun lint`, whose message is the file's list, so that the linter's syntax tree is read and no text |
| Unused exports | `scripts/unused.ts` with its list of reasons, and `test/unused.test.ts` with planted ones |
| The page's fields | `test/web/pagefields.test.ts` with `test/support/contracts.ts` |
| CI | The `lint` job in `.github/workflows/ci.yml`; rows in `docs/testing/README.md` and `static-analysis.md` |

### Decided while building

| Point | Decision |
| --- | --- |
| Several rules in place of one | Names of globals, modules, parts of `Bun` and `process`, shells and everything else are five rules of the linter's. An override then repeats one short list, not all of them |
| What isn't listed | Refused: the lists of modules and of parts of `Bun` and `process` name what is harmless, not what is dangerous |
| `import()` | Of a file of ours by its written name it is an import like others, which the architecture test reads. Anything else is refused everywhere, so no file needs a permission |
| `.constructor` | Comparing it and asking its `name` is harmless; any other use is refused |
| `process.kill` | A permission too: six files have it |
| Shell names, TLS checks, `homedir()`, starts by the C library | The linter takes these over as well |
| `require`, `declare`, `globalThis` | `require` may only be handed on by the engine's program, for its escape test; nothing is declared by hand, as such a name hides the real one from the rules; `globalThis` may be passed on by the realm, not looked into |
| `Bun.file` | The process runner's alone: with an `s3://` address it opens a connection by itself |
| What the engine's program and the local reviewer may do beyond the others | Written out in the architecture test too, name by name |
| Unused | An export that its own file uses isn't dead, so it passes, though it needn't be exported (some 220) |
| Rules off for tests and `compare/` | Beside the untyped values: `unbound-method` and `no-implied-eval`, as they replace methods and run pieces of the page |

## What can go wrong

| Case | Answer |
| --- | --- |
| A new Bun version changes the default rules | Bun is pinned; the update shows it |
| An override replaces a rule's options instead of adding to them | An allowed file repeats the rule's whole list with its part; AC-03 is tested in each such file too |
| Somebody disables a rule in a comment | Allowed only with a reason; for the rules on what a module may do not at all, which a test checks |
| A fix of a finding changes behaviour | Each fix of `src` is small and by itself; when in doubt the place gets a reason instead |
