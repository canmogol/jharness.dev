# Plan 250 — Test strength

Spec: `spec.md` · Status: Draft · Created: 2026-12-29

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I to VIII | Unchanged. A real fault that a check finds is fixed with a test that fails first | Yes |
| IX | No package: the syntax tree is the linter's, coverage is Bun's, the rest are scripts of ours | Yes |
| X | Each new check is shown to fail on a planted fault | Yes |
| XI | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| The list of skips | `scripts/test-skips.json`, read by `scripts/test-files.py`; cases in `scripts/test-files-test.py` |
| Real tools | A job in `.github/workflows/nightly.yml`; downloads pinned as in `.github/actions/host-setup` |
| Planted faults | `scripts/mutants.ts`, with the linter's plugin as `scripts/modules.ts` has it; shares in `scripts/mutant-shares.json`, reasons for harmless survivors beside them |
| Which tests to run | The imports that `scripts/modules.ts` reads, followed from each test file; times from `scripts/test-times-*.json` |
| Coverage | `scripts/coverage.ts` adds up the lcov files of the parts and holds the floors |
| Guided input | `scripts/fuzz.ts`, with the rules that the `*FuzzTest`s check, taken out of those tests so that both use them |

## Measured before (Bun 1.5.0, `22324db1`)

| What | Result |
| --- | --- |
| Places for a fault | security 541, engine 665, net 3,100, process 5,396 |
| Time for one fault | 0.1 to 0.3 s in three of the four files tried, four at a time |
| First sample, each file with one test file only | Survivors: permissions 3 of 40, networkrules 10 of 41, filepolicy about 13 of 40. Other tests may notice them |
| Lines reached by the tests of `net` and three of `security` | 95 to 100 % for most files; `net/html.ts` 77 %, `net/htmltokens.ts` 87.5 %, `net/jsonfields.ts` 83 % |
| `codeCoverageForFile` of `bun:jsc` | Answers inside a test with `--coverage`, and moves while the test runs. Its speed isn't measured |

## What can go wrong

| Case | Answer |
| --- | --- |
| A planted fault in the file rules lets a test really write or delete what it expects to be refused, in the home too | Outside CI each run is inside `bwrap`: everything read-only but its copy of the repository and an empty `/tmp`, an empty home, processes and network of its own. Tests that need our sandbox can't run in there; they are left out and named, and CI has them. Without `bwrap` (macOS) the script refuses. Everywhere: a time limit and a memory limit |
| A planted fault in the code that ends processes ends all of the user's (`kill(-1)`, a check for the group's number turned round) | Faults in `src/process` and `src/engine`, and in any file that may call `process.kill`, are planted only on CI's own machine: the script refuses them unless `GITHUB_ACTIONS` is set. No option turns that off |
| A test that is unsteady makes a fault look noticed | The tests of a file first run without a fault; one that fails then stops the job |
| A fault makes an endless loop | The time limit counts as noticed, and is reported apart |
| A download for the real tools changes | Pinned by checksum: the job fails and says which |
