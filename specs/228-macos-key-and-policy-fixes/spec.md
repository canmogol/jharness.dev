# Spec 228 — macOS: keys out of a build's sight, and protected names in every spelling

Status: Done · Phase: After v0.1 · Created: 2026-12-23 · Decision: D-262 (proposed, Q273 below)

## Summary

The macOS part of the 0.0.4 release test found four gaps.

| Finding | Severity | Gap |
| --- | --- | --- |
| F-M01 | High | On macOS a sandboxed process can learn the environment JHarness was started with, a model key in it included |
| F-M02 | High | Another spelling of `.jharness` gets past the rule that the agent can't change the project's configuration, on a file system that ignores case, while the folder doesn't exist |
| F-M03 | Medium | With the home as the workspace the agent reads and overwrites the user's keychain files; `/mount` takes that folder |
| F-M04 | Low | A session whose terminal window closes leaves its temp folder behind |

## Roadmap items

- macOS findings of release test 4 (F-M01 to F-M04; spec 228, before 0.0.4)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I start JHarness with a key in the environment, and no build, tool or server it starts finds the key in JHarness | Constitution, Article VII |
| — | The agent can't change `.jharness/`, however it writes the name | D-041 |

## Design

| Piece | What it does |
| --- | --- |
| What JHarness was started with (macOS) | The system gives any process of the same user the environment and arguments another was started with. No Seatbelt rule stops it (see `plan.md`, what was tried). The system reads them from the process's own memory, so `ProcessBlock.hide`, called first in `main`, gives the process a copy of its environment elsewhere and clears that memory, and the arguments after the program's name. If that fails, JHarness doesn't start |
| Linux | A child has its own process namespace and sees no process outside it; a test now holds that |
| Memory of other processes | On macOS the sandbox refuses it to the system's own tools; a test holds that |
| One rule for spellings | `Spelling.key` gives every spelling of a name one form: case folded fully, Unicode normalized, and without the invisible characters HFS+ ignores. Measured on APFS and HFS+ |
| `.jharness` | The project's folder is refused by that form, whether it exists or not, and on Linux too: a repository made there is checked out on a Mac. `write`, `edit`, `move` from and to, `delete`, `clone`, language-server edits, `restore`, `switch` and `pull`. Staging stays allowed (spec 114) |
| `~/.jharness` and the home's credential files | Compared by the same form, in the workspace and in mounts |
| The deny list | On macOS, where it already ignores case and normalization, it now also skips the characters HFS+ ignores |
| Instruction files, a tool's `folder`, `reads` and `writable` | The same form for `.jharness`, `.git` and the home's protected names |
| Processes on HFS+ | Seatbelt folds names as APFS does, but doesn't skip HFS+'s ignored characters; it matches a folder that exists wherever it is. On such a volume JHarness makes `.jharness` at the start, as it always does on Linux |
| More hidden places in the home | `~/Library/Keychains`; `~/.appstoreconnect`, `~/.private_keys` and `~/private_keys`, where Apple's upload tools look for App Store Connect keys: private keys in plain text, which no deny glob matches. A tool's `reads` can give the last three back, never the keychains |
| `/mount`, `api.requestMount` | A folder that is or lies in a hidden credential place is refused, `~/.ssh` included |
| Temp folders | A session holds a lock on a file in its temp folder. The system lets go of it when the process ends, however it ends. Each start removes, in the background, the folders of this user whose lock is free. A folder without that file, not the user's, or behind a link is left alone |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On macOS, while a session runs, the system shows neither the environment nor the arguments JHarness was started with; JHarness and the processes it starts get their environment as before; on the JVM and in the native binary |
| AC-02 | On Linux a sandboxed child finds neither for any process outside its sandbox |
| AC-03 | On macOS a sandboxed child gets nothing of an outside process from the system's tools that show arguments, environment or memory |
| AC-04 | Every call that writes refuses `.jharness` in every spelling APFS or HFS+ takes for it, before the folder exists and after; other names stay open |
| AC-05 | `switch`, `pull` and `restore` that would change the folder in another spelling are refused |
| AC-06 | `~/.jharness` and the home's credential places are refused in every spelling, before they exist, in the workspace and in a mount |
| AC-07 | With the home as the workspace, the keychain folder and the App Store Connect key folders can't be read, listed, written, staged, moved or deleted; children can't read them; `/mount` refuses them and `~/.ssh` |
| AC-08 | A killed session's temp folder goes at a later start; a running session's (this process's or another's), another user's, one without the lock file and what a link leads to stay |
| AC-09 | Threat model, security suites and user guide say it, with what remains |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| On macOS a sandboxed process can still learn what the user's **other** processes were started with, unless macOS protects them (it does for its own programs, such as `zsh` and `bash`). A key exported in a shell is also in every program started from it: a terminal multiplexer, an editor | Neither Seatbelt nor JHarness can stop it. Keep the key in `~/.jharness/secrets`, which no process can read, rather than in the environment (Q273) |
| The same goes for what JHarness gives a process it starts: an MCP server's `secretEnv`, a run's own proxy password | The value has to be in that process's environment. The proxy password works only for this session's proxy |
| Folders left by versions without the lock file | Nothing says whether such a session still runs. The user removes `$TMPDIR/jharness-*` when no JHarness runs |
| On Linux the deny list keeps case, so on a disk there that ignores case (a USB stick) another spelling of `.env` opens it | As before (spec 216); part of the file-hiding redesign. `.jharness` and the home's places don't have the gap |
| Browser profiles, cookies and password managers' own data under `~/Library` | Not on the list on either system; the list holds what developer tools keep |

## Open questions

| ID | Question | Recommendation, built |
| --- | --- | --- |
| Q273 | What should JHarness do about keys in the environment on macOS, where other programs' environments stay readable to a build? (a) Clear its own and say in the guide to use `~/.jharness/secrets`; (b) also show a notice at each start when a key comes from the environment; (c) refuse keys from the environment on macOS | (a). It closes what JHarness can close. (b) would show at each start for people whose shell is protected by macOS already; (c) breaks working setups and headless runs |

## Out of scope

- Signing the binary, and flags that make macOS itself protect it: they'd cover only signed releases, and not the arguments.
- The file-hiding redesign.

## Dependencies and assumptions

- Measured on macOS 27.2.1 on Apple Silicon. No new dependency, binary or process type.
