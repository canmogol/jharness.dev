# Spec 222 — A denied folder denies what it holds

Status: Ready · Phase: After v0.1 · Created: 2026-12-22 · Decision: D-255

## Summary

`files.deny: ["a/vault"]` denies the path `a/vault` and nothing in it: `DenyList.denied` tests a glob with a `/` against the
whole path only, so `api.readFile("a/vault/x")` reads the file and a write changes it. Listings, the Java search and the OS
sandbox's walk stop at the folder, so the gap shows only to a call that names the file. Globs without a `/` (`vault`) and
folder globs (`a/vault/**`) work. The user guide says a folder `files.deny` names is denied. Found while building spec 217;
the user decided on 2026-12-22 to fix it in its own spec before the 0.0.4 preview, and to
make four spellings that are silently not applied today work as in `.gitignore`.

## Roadmap items

- A folder a `files.deny` path glob names (`a/vault`) is denied with everything in it, for every call that names a path in it, and `vault/`, `/vault`, `./vault` and `**/vault` work as in `.gitignore` (user, 2026-12-22; spec 222, after spec 217, before 0.0.4)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I deny `config/private` and the agent can't read `config/private/token.txt`, however it names the file | The user guide's promise |

## Design

| Piece | What it does |
| --- | --- |
| The rule | `DenyList.denied` tests the path globs against the path and every folder above it, as it already tests name globs against every part. So whatever the walks skip as a folder, a call by name refuses too |
| Globs that match folders by wildcard | `a/*` denies `a/x/y` as well: listings and children already treat `a/x` as denied whole |
| `reads` in a tool file | Unchanged. `ChildSandbox` uses `DenyList.only` as a list of what a child may read back; there the wider match would expose more, so `only` lists keep today's exact match |
| Build folders | Unchanged (D-249, D-251): `target/classes` hides nothing in a real `target`; a denied folder at or above a build folder keeps it denied |
| Case and Unicode | Each folder above goes through the same matching as the path (spec 216) |
| `vault/`, `a/vault/` | The trailing `/` is dropped: `vault` at any depth, `a/vault` from the top, each with its contents. A file of that name is denied too, where `.gitignore` takes folders only: the stricter reading, and one that doesn't depend on what is on disk |
| `/vault`, `./vault` | `vault` at the top of the workspace or mount only, with its contents |
| `**/vault`, `**/vault/**` | At every level, the top included |
| Where the spellings are read | In `DenyList`, once; rg's `-g` exclusions get globs that mean the same. Not for a tool file's `reads` |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With `a/vault` denied, `read`, `write`, `stage` and `delete` refuse `a/vault/x` and `a/vault/d/x`, given relative, with `./`, absolute, through a link, and in a mount; `hidden` hides them. The test fails before the fix |
| AC-02 | `a/vaults/x`, `b/vault/x` and `a/x` stay open; with `a/*` denied, `a/x/y` is refused and `a` itself isn't |
| AC-03 | For one table of globs and paths, calls by name, the Java search, rg, the sandbox's walk and git output agree on what is denied |
| AC-04 | A tool file's `reads` glob gives back exactly what it did before: `a/vault` doesn't give back `a/vault/.env` |
| AC-05 | Spec 217's and 213's build folder tests pass unchanged |
| AC-06 | On macOS another case or Unicode form of the folder (`A/Vault/x`) is refused; on Linux case counts |
| AC-07 | Each spelling denies what the design table says and no more (`/vault` leaves `b/vault` open), also with wildcards and combined (`/a/vault/`, `./a/*`); it is in AC-03's table; a `reads` list with any of them gives back what it did before |
| AC-08 | D-255, the threat model (T-10) and the user guide's deny list paragraph say it |

## Out of scope

- The file-hiding redesign, and other names a file system takes as equal.
- Rejecting or warning about globs that match nothing; the rest of `.gitignore`'s syntax (`!` to re-include, comments).

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | `vault/`, `a/vault/`, `/vault` and `./vault` deny nothing in calls by name today, and `**/vault` misses a `vault` at the top. Should they work as in `.gitignore`? | Yes (the user, 2026-12-22) |

## Dependencies and assumptions

- Specs 177, 213, 216 and 217 (D-251); built after #357 merges, as it changes the same classes.
- No new dependency, binary or process type.
