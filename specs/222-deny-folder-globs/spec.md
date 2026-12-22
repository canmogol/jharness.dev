# Spec 222 — A denied folder denies what it holds

Status: Done · Phase: After v0.1 · Created: 2026-12-22 · Decision: D-255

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
| `reads` in a tool file | Unchanged. `ChildSandbox` uses `DenyList.only` as a list of what a child may read back; there the wider match would expose more, so `only` lists keep today's exact match. A `reads` glob gives back what it names read-only, also in a folder only the wider reading denies (`a/vault/`), whose deny-listed files stay hidden as they were |
| Build folders | Unchanged (D-249, D-251): `target/classes` hides nothing in a real `target`; a denied folder at or above a build folder keeps it denied |
| Case and Unicode | Each folder above goes through the same matching as the path (spec 216) |
| `vault/`, `a/vault/` | The trailing `/` is dropped: `vault` at any depth, `a/vault` from the top, each with its contents. A file of that name is denied too, where `.gitignore` takes folders only: the stricter reading, and one that doesn't depend on what is on disk. `*/` and `**/` therefore deny everything, as `*` and `**` do |
| `/vault`, `./vault` | `vault` at the top of the workspace or mount only, with its contents |
| `**/vault`, `**/vault/**` | At every level, the top included |
| Where the spellings are read | In `DenyList`, once; rg's `-g` exclusions get globs that mean the same. Not for a tool file's `reads` |
| One meaning per glob | A glob is read once as a name and where it counts (every level or the top), and every pattern and rg's glob come from that, so marks combine (`**/a/vault/`, `./**/a/*`) |
| The home's hidden list | A workspace `reads` glob gives back nothing in it or in `~/.jharness` when the workspace reaches the home, whatever `files.deny` says; only `~/PATH` does (spec 177). On Linux `.npmrc` in both lists gave back `~/.npmrc` before this spec too. What `~/PATH` names is read-only with the home as the workspace too; before, `~/.npmrc` read back was writable there |
| Links in a denied folder | A deny-listed link hides the file it leads to (spec 177). It still does when the folder it is in is denied, if a glob matches the link and no folder above it: denying `certs` must not show what `certs/prod.key` leads to. `vault/readme` in `vault/**` hides no README. Links in a denied build folder aren't looked at, as without the glob |
| The walk | `WorkspaceHides` decides each entry in one place: open, left alone, hidden, given back |
| Globs with nothing left | `/`, `./`, `.` and an empty glob deny nothing. rg gets none of them: an empty glob emptied every rg search before |
| Absolute paths | One in the workspace is checked relative to it as well; one outside has no folders from the top, so `*/home` doesn't hide `/home/me/x` |
| Mounts | The globs count from the mount's root. The Java search takes that root from the file policy, so `/vault` doesn't leave out `docs/b/vault` in a search of `docs/b` |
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
| AC-09 | A tool's workspace `reads` glob shows nothing on the home's hidden list or in `~/.jharness`; what it gives back is read-only for the tool in every spelling, and so is a hidden file `~/PATH` gives back with the home as the workspace |
| AC-10 | Adding a glob to `files.deny` never shows a child a file that was hidden without it, links included. One exception, as before this spec: a folder `files.deny` names as `a/vault` and a tool reads back as `a/vault` comes back whole |

## Out of scope

- The file-hiding redesign, and other names a file system takes as equal.
- Rejecting or warning about globs that match nothing; the rest of `.gitignore`'s syntax (`!` to re-include, comments, `a/**/b` matching `a/b`).

## Differences between the readers that stay

What an engine finds and the file policy denies is dropped before the agent sees it (`HostApi`), so none of these shows anything.

| Difference | Reader |
| --- | --- |
| `x/**` counts from the top only (spec 217), and not a file `x` | rg |
| Case and Unicode forms of a name aren't folded in `-g` globs | rg |
| A glob with a `/` isn't applied in a mounted folder, whose paths rg sees as absolute | rg |
| `a/**/b` also leaves out `a/b`, and `[^x]` is read as "not x" where the deny list takes `^` literally: rg leaves out files that calls by name open | rg |
| `[!x]` also matches a `/`, so `a[!x]b` leaves out `a/b`, which opens by name | rg |
| Deny-listed files in build folders, searched from above (D-251) | rg and the Java search |

## Open questions

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | `vault/`, `a/vault/`, `/vault` and `./vault` deny nothing in calls by name today, and `**/vault` misses a `vault` at the top. Should they work as in `.gitignore`? | Yes (the user, 2026-12-22) |

## Dependencies and assumptions

- Specs 177, 213, 216 and 217 (D-251); built after #357 merges, as it changes the same classes.
- No new dependency, binary or process type.
