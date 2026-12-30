# Plan 256 — Deny globs ignore case everywhere

Spec: `spec.md` · Status: In progress · Created: 2026-12-30

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I, II | Nothing new outside the two programs; agent code reaches files through `api` alone | Yes |
| III, IV | `rg` gets `--iglob` in place of `-g` for the deny globs, still typed arguments. More is hidden from processes, and what was hidden stays so (AC-09) | Yes |
| V | No network | Yes |
| VI | Nothing new crosses to the engine | Yes |
| VII | Secrets are hidden in more spellings; what gives back or opens keeps case | Yes |
| VIII | No new action. The event of an `rg` run shows the new arguments | Yes |
| IX | No package | Yes |
| X | Each row of the spec's tables has a test on both systems | Yes |
| XI | This spec. It amends spec 216's AC-18, with D-317 | Yes |

## Design

| Piece | Where |
| --- | --- |
| A list that denies ignores case; one "as written" takes the system's rule | `src/security/denylist.ts`: the constructor's default. `IGNORE_CASE` becomes `READS_IGNORE_CASE`, for what it is still about |
| `each`, `apart`, `namesEntry` ask as their list does; `only` and `asWritten` as the system | No change, but a test for each |
| What case kept hides stays hidden: a glob with `[!` has a twin that keeps case; an entry and the folders above it are asked in one way, then in the other | `src/security/denylist.ts`: `#caseKept`, `each`, `byItself`, `namesEntry`; `src/process/workspacehides.ts`: `#hidesItself` |
| One form for an ASCII name; a glob compiled once when folding gives the same pattern | `#forms`, the constructor |
| The cases of an ASCII letter without the table of all letters, whose making takes some 17 ms | `src/events/glob.ts`: `casesOf` |
| `--iglob` for the deny globs, `-g` for the agent's glob and hidden places | `src/process/search.ts`. `rg` applies all `--iglob` after all `-g`, and the last match counts, so an exclusion still wins over the agent's glob |
| Comparisons | The Java side asks `DenyList.withCase(globs, true)` |

## What could go wrong

| Risk | Answer |
| --- | --- |
| A list that gives back starts to ignore case, and shows more | Tests of `reads` and `asWritten` on Linux, by name and through the walk |
| `rg` leaves out what the deny list doesn't name, and the searches differ | `rg` folds ASCII letters only; a test asks both about the same names. Where `rg` reads a glob in its own way it leaves out more, as before |
| The short cut for ASCII gives another answer than the full folding | A test compares both for random globs and names |
| A glob that is no longer compiled twice denies less | Left out only when both patterns are the same; classes with a range are always compiled twice |
| A project's 500 globs run out of steps, and everything is denied | Steps measured before and after |
| Without case a list hides less: a class with `[!`, a rule about what is not denied (a link's folder, a definition's folder) | Each is asked with case kept too; a test asks random globs and names whether any denial is lost |
| A project's slow globs hold up the search for links through a new question | Each question to them counts against their 250 ms; a test with links that lead to a folder above |
| A tracked `.Env` that git names in another case than the disk | git's own listing gives the exact name for its exclusions |

## Measured (2026-12-30, Linux server)

| What | Before: case kept | Any case, without the short cuts | After |
| --- | --- | --- | --- |
| Deny list, 20,000 ASCII names | 22 to 26 ms | 78 ms | 26 to 36 ms |
| 100,000 | 99 to 105 ms | 406 ms | 123 to 147 ms |
| 20,000 names with an umlaut | 20 ms | 288 ms | 190 to 240 ms |
| 500 project globs, 2,000 names | 99 ms | 251 ms | 98 ms |
| Walk for a process, 100,000 files, on a quiet machine, both by turns; the first walk | 232 ms; 258 ms | | 260 ms; 291 ms |
| The same with a project's 20 globs such as `[!a-z]N*` | 0.9 s | | 2.1 s |
| A session opens in 20,000 files | 88 to 101 ms | | 83 to 98 ms |
| `rg` over 100,000 matching files in `Data/`, `data` on the list | | 11.2 s; 0.02 s when the case agrees | 0.02 s |
| `rg` lists 100,000 files, nine globs with `-g` and with `--iglob` | 390 ms | | 340 ms |
