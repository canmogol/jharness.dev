# Spec 228 — macOS: keys out of a build's sight, and protected names in every spelling

Status: Done · Phase: After v0.1 · Created: 2026-12-23 · Decision: D-262 (Q273 below)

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
| What JHarness was started with (macOS) | The system gives any process of the same user the environment and arguments another was started with. No Seatbelt rule tried stops it (see `plan.md`). The system reads them from the process's own memory, so `ProcessBlock.hide`, called first in `main`, gives the process a copy of its environment elsewhere and clears that memory, and the arguments after the program's name. Until it ran they can still be read. If it fails, JHarness doesn't start |
| Linux | A child has its own process namespace and sees no process outside it; a test now holds that |
| Memory of other processes | On macOS the sandbox refuses it to the system's own tools; a test holds that |
| One rule for spellings | `Spelling.key` gives every spelling of a name one form: case folded fully, Unicode normalized, and without the characters HFS+ ignores; a name is cut at the first of the two characters that end one on exFAT on macOS. Measured on APFS, HFS+, exFAT and FAT |
| `.jharness` | The project's folder is refused by that form, whether it exists or not, and on Linux too: a repository made there is checked out on a Mac. `write`, `edit`, `move` from and to, `delete`, `clone`, language-server edits, `restore`, `switch` and `pull`. Staging stays allowed (spec 114) |
| `~/.jharness` and the home's credential files | Compared by the same form, in the workspace and in mounts |
| The deny list | On macOS, where it already ignores case and normalization, it now also skips the characters HFS+ ignores |
| Instruction files, a tool's `folder`, `reads` and `writable` | The same form for `.jharness`, `.git` and the home's protected names |
| Processes on HFS+ and exFAT | Seatbelt folds names as APFS does, but doesn't skip the characters these two ignore; it matches a folder that exists wherever it is. On such a volume JHarness makes `.jharness` at the start, as it always does on Linux |
| More hidden places in the home | `~/Library/Keychains`; `~/.appstoreconnect`, `~/.private_keys` and `~/private_keys`, where Apple's upload tools look for App Store Connect keys: private keys in plain text, which no deny glob matches. A tool's `reads` can give the last three back, never the keychains |
| `/mount`, `api.requestMount` | A folder that is or lies in a hidden credential place is refused, `~/.ssh` included |
| A session that a signal ends | When the window closes (SIGHUP), on SIGTERM, and on Ctrl+C with `-p`, `Ending` asks the main thread to finish: the prompt or question ends, the turn, the subagents and a running slash command stop, the session closes as always (its processes first, its temp folder after them) and the terminal gets its settings back. After 8 s the session is closed from the handler, after 4 more the program ends as it is; a second Ctrl+C ends it at once; a second SIGHUP doesn't, as a shell in the window sends its own on top of the system's. The exit code is 128 and the signal's number. A signal the program was started to ignore (`nohup`) stays ignored |
| A session that is still opening | It can wait long, for a server that doesn't answer. `Opening` keeps what was made so far. A signal interrupts the opening, kills its processes and refuses new ones; an opening that ends early, or fails by itself, removes its temp folder and closes its proxy and logs |
| Removing folders | `NonBlockingFolder.deleteTree` opens every folder from the one above it, follows no link, and removes each name in the open folder that held it, so a process that swaps a folder for a link meanwhile sends nothing elsewhere. Used for the session's temp folder, old checkpoints, dictation's and the agent check's temp folders; the emptied folders of `api.deleteFolder` go the same way |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On macOS, once the native binary's `main` has begun and cleared them, the system shows neither the environment nor the arguments JHarness was started with; JHarness and the processes it starts get their environment as before. On a JVM the same holds for JHarness's own process, not for the helper Java starts each child through |
| AC-02 | On Linux a sandboxed child finds neither for any process outside its sandbox |
| AC-03 | On macOS a sandboxed child gets nothing of an outside process from the system's tools that show arguments, environment or memory |
| AC-04 | Every call that writes refuses `.jharness` in every spelling APFS, HFS+ or exFAT takes for it, before the folder exists and after; other names stay open |
| AC-05 | `switch`, `pull` and `restore` that would change the folder in another spelling are refused |
| AC-06 | `~/.jharness` and the home's credential places are refused in every spelling, before they exist, in the workspace and in a mount |
| AC-07 | With the home as the workspace, the keychain folder and the App Store Connect key folders can't be read, listed, written, staged, moved or deleted; children can't read them; `/mount` refuses them and `~/.ssh` |
| AC-08 | A session that SIGHUP, SIGTERM or, with `-p`, Ctrl+C ends stops its processes, removes its temp folder, leaves the terminal as a normal end does and ends within a bound, also while it is still opening; on macOS a process that detached itself from the build that started it can outlive the session, still in its sandbox, and keep the folder there; an ignored SIGHUP stays ignored |
| AC-10 | Removing a session's temp folder, or a folder with `api.deleteFolder`, takes nothing outside it, also when a process swaps a folder in it for a link meanwhile |
| AC-09 | Threat model, security suites and user guide say it, with what remains |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| On macOS a sandboxed process can still learn what the user's **other** processes were started with, unless macOS protects them (it does for its own programs, such as `zsh` and `bash`). A key exported in a shell is also in every program started from it: a terminal multiplexer, an editor | Neither Seatbelt nor JHarness can stop it. Keep the key in `~/.jharness/secrets`, which no process can read, rather than in the environment (Q273) |
| On macOS JHarness's own can be read from its start until `main` has cleared them: some hundredths of a second, longer the first time a new binary runs, as macOS checks it first. A process of another session that runs then can catch it | Most of that time passes before any code of JHarness runs. The same advice |
| On macOS what JHarness puts in the environment of a process it starts can be read while that process runs: an MCP server's secrets, the git token during `clone`, `fetch`, `pull` and `push`, a run's own proxy password | The proxy password works only for this session's proxy. For the git token see the proposal below |
| On a JVM (development only), Java starts each child through a helper that gets JHarness's whole environment for a moment | The binary that ships starts them itself |
| On macOS a process that detached itself from its build isn't found when the session ends, and can keep the temp folder | macOS has no process namespace (D-056). The process stays in the sandbox |
| A temp folder stays, without a word, when it holds a folder whose name isn't valid text, or a tree deeper than the open files the system allows (about 60 levels with macOS's default) | Only something that makes such names or trees on purpose gets there, and nothing outside the folder is touched |
| A killed session (`kill -9`, a crash, a power cut) leaves its temp folder | Removing it at a later start means trusting what a build could have written there. The user guide says how to remove it |
| On Linux the deny list keeps case, so on a disk there that ignores case (a USB stick) another spelling of `.env` opens it | As before (spec 216); part of the file-hiding redesign. `.jharness` and the home's places don't have the gap |
| Browser profiles, cookies and password managers' own data under `~/Library` | Not on the list on either system; the list holds what developer tools keep |

## Questions

Confirmed by the user, 2026-12-23.

| ID | Question | Answer, built |
| --- | --- | --- |
| Q273 | What should JHarness do about keys in the environment on macOS, where other programs' environments stay readable to a build? (a) Clear its own and say in the guide to use `~/.jharness/secrets`; (b) also show a notice at each start when a key comes from the environment; (c) refuse keys from the environment on macOS | (a). It closes what JHarness can close. (b) would show at each start for people whose shell is protected by macOS already; (c) breaks working setups and headless runs |

## Proposal: the git token out of the environment

Not built. Git can read the header with the token from a configuration file it is told to include. JHarness would write that
file for one call (mode 0600, in a folder that only this git process's sandbox shows, hidden from every other child) and
remove it after. It needs a sandbox rule for one more path on both systems and tests with a real server, so it belongs in a
spec of its own.

## Out of scope

- Signing the binary, and flags that make macOS itself protect it: they'd cover only signed releases, and not the arguments.
- The file-hiding redesign.

## Dependencies and assumptions

- Shutdown hooks do run on these signals in the native binary, but all at once, JLine's among them, and the program ends when they have; so the handler leads the main thread out instead.
- Measured on macOS 27.2.1 on Apple Silicon. No new dependency, binary or process type.
