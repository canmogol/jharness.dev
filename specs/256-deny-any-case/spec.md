# Spec 256 — Deny globs ignore case everywhere

Status: Done · Phase: Bun · Created: 2026-12-30

## Summary

The list says `.env`. On macOS `.ENV` is hidden too; on Linux it is open, and so are `Server.KEY` and a folder `Vault` for `*.key` and `vault`. From this spec on one rule holds everywhere: the deny list ignores case (user, 2026-12-26; D-317).

| Case, on Linux | Now | After |
| --- | --- | --- |
| `.ENV`, `Server.KEY`, `ID_RSA`, with the built-in list | Open | Hidden |
| `Secrets/` in the sources, when the list says `secrets` | Open | Hidden with everything in it. That is the price; the guide says how to hide less |
| A tool's `reads: [".env"]` | Gives back `.env` | The same: `.ENV` stays hidden |
| A folder `Target` or `Node_Modules` | An ordinary folder, no build folder | The same |

## Roadmap items

- Deny globs ignore case on Linux too, as on macOS: `.ENV` is hidden when the list says `.env`; a tool's `reads` and the build folders keep case (user, 2026-12-26)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When I hide `*.key`, my agent doesn't read `Server.KEY` | D-317 |
| — | My list hides the same files on my Mac and on the Linux server | D-317 |

## Design

**What ignores case.** Every use of the deny list that hides: the built-in globs, the user's and a project's, by name and by path, in the workspace and in mounts. So calls, both searches, listings, git's output, `git add`, mentions, instruction files, definitions, folders given to tools, links, and the walk for processes.

**What keeps case on Linux**, since more matches would show more. On macOS it does what it did.

| Use | Why |
| --- | --- |
| A tool's `reads` | It gives a file back only by the name it says |
| The deny globs as written, when a tool reads a folder back | They decide whether secrets in the folder stay hidden. A folder that a glob names in another case comes back without them |
| `node_modules` and `target` | What lies in them is open |

**What counts as the same name.** The folding that macOS had, unchanged:

| Kind | Example |
| --- | --- |
| One character to one | `.ENV` is `.env`, `CLÉ` is `clé` |
| One to several | `paßwords` is `passwords`, `conﬁg` is `config` |
| Turkish | `İ` and `ı` count as `i` |
| Classes | `[a-c]x` matches `Bx`. `[A-Z]*` therefore hides every name that starts with a letter. No built-in glob and no example that JHarness ships has a class |

**Nothing opens.** What a list hides with case kept, it hides now too, on every system:

| Case | Why it needs a rule |
| --- | --- |
| `[!a-z]*` and `TOKENS.txt` | Without case the class leaves out both cases of its letters. So a glob with such a class is also asked with case kept, and denies when either way does |
| The list says `vault`, and the link `Vault/vault` leads to `config/prod.txt` | A link hides its target only when no folder above it is denied by the same glob (D-255), and `Vault` is denied now. So link and folders are asked with case kept, and then without; the link counts when either way says so. `Vault/readme` hides nothing, as `vault/readme` |
| A skill, command, function or agent that a glob names | The same two ways: a glob must name the entry, and not only its folder |

**Search with `rg`.** Its result is filtered by the file policy, so it is right in any case. But a folder that `rg` doesn't leave out costs a question for each file: with `data` on the list, 100,000 matching files in `Data/` took 11 s. So `rg` gets the deny globs with `--iglob`, on macOS too. The agent's own glob keeps its case.

**Speed.** A plain ASCII name has one form, its small letters, and a glob is compiled once when folding changes nothing about it.

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On Linux and macOS a deny-listed name in another case is refused by calls that name it, left out of listings, both searches, git's status, diff and show, `@` mentions, instruction files and definitions, and hidden from processes: built-in, user's and project's globs, by name and by path, in a mount too |
| AC-02 | A tracked `.Env` shows in no output of git; `git add` of a folder with `Server.KEY` leaves it out and counts it |
| AC-03 | `reads: [".env"]` gives back `.env` and not `.ENV` on Linux. A folder given back that a glob names in another case comes back without its secrets |
| AC-04 | `Target` and `Node_Modules` are no build folders: what the list names in them is hidden |
| AC-05 | Of two files that differ only in case both are hidden. Names that fold to several characters, the Turkish i and classes count as in the table above, on both systems |
| AC-06 | Both searches give the same result for names in any case, and `rg` doesn't look into a folder that a glob names in another case |
| AC-07 | The deny list takes at most 1.5 times as long as before for a walk over 20,000 and 100,000 ASCII names; a session in 20,000 files opens at most 20 ms later; the benchmarks' limits hold. An ordinary list of 500 project globs takes no more steps than before |
| AC-08 | The comparisons with 0.0.6 ask its deny list without regard to case, find no kind of difference that master doesn't have, and find a planted one |
| AC-09 | Whatever a list hides with case kept is hidden: random globs, those with `[!` among them, and random names lose no denial by path, as an entry, in the workspace, as a definition or as a link; calls and processes alike |
| AC-10 | D-317, the guide with the way out, and the threat model say it |

## What remains

| Limit | Why |
| --- | --- |
| `secrets` and `Secrets` side by side in one folder: no glob hides only one of them | One rule everywhere. `/secrets` or `conf/secrets` helps when they lie in different folders |
| `rg` reads some globs in its own way: a class that leaves something out also takes a `/` (`a[!b]c` leaves out `a/c`), and `?` takes one byte (`??` leaves out a file named `é`). Such files are missing from its results | It shows less, not more, and did so before |
| A file that was open until now may be hidden after an update. None that was hidden opens, but for the next row | Intended; the changelog says it |
| On macOS a folder that was hidden can open when three things meet: a class that leaves letters out (`[!a-z.]*`), a folder that it hides only since this spec (`sub/b/X.Sec`), and a denied link in there that leads to a folder above (`X.Sec/.ENV` to `sub/b`) | The link now lies in a hidden folder, and such a link hides nothing (D-255). `X.Sec` itself is hidden |
| Two files or folders side by side whose names are one in another spelling, and a deny-listed link leads to one: calls refuse the other too, with all that a folder holds, and processes read it. So `notes` and `Notes/`, `straße` and `strasse`, `é` as one character or two, `ﬁ` and `fi`, a name with an invisible joiner | Spec 254 compares linked files in any spelling, and this spec leaves that as it is. No glob and no link names the other one |
| A project's list with many classes such as `[!a-z]` makes the walk before a process more than twice as slow: 2.1 s instead of 0.9 s for 100,000 files and 20 such globs | Each such glob is asked in both ways. Its steps for one path are as bounded as before, and a search for links gives a project's globs 250 ms in all |

## Out of scope

- The words of git's messages (spec 255).
- The agent's own globs in `listFiles` and `grep`: they keep case.
