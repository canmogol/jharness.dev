# Spec 253 — The file rules agree everywhere

Status: Draft · Phase: Bun · Created: 2026-12-29

## Summary

Three places where the rules on files disagree or say something wrong, and a test that asks every place about the same files. From spec 236, which was built for the Java version and never merged (D-310).

| Case | Now | After |
| --- | --- | --- |
| `files.mounts` in the settings names the home, a folder that holds it, or `/` | It is mounted, though `/mount` refuses it (D-115) | It isn't mounted, a notice says why, and the session starts |
| A deny-listed link in the workspace leads to the workspace, to a folder above it or to the system's programs (`/usr`) | No build starts: what the link leads to is hidden, and the build's folder or its programs with it | It hides nothing, and builds start. The link itself stays refused, by its name |
| A call names a file in a folder that can't be read | "changed after it was checked", or "no such file" | The folder is named, and that it can't be read |
| Whether every place gives the same answer about a file | Tested for the ways to write a deny glob | Tested for links, build folders, nested repositories and other spellings too; each difference made on purpose has its reason in the test |

## Roadmap items

- The file rules agree everywhere (from spec 236)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | When my settings ask for something that JHarness refuses, I learn what and why, and can still work | D-115 |
| — | A link in a project that leads upwards or to the system's programs doesn't stop my builds | D-041 |
| — | When a folder can't be read, my agent hears so, and doesn't look for a file that "changed" | D-242 |

## Design

| Piece | What it does |
| --- | --- |
| Mounts in the settings | One rule for `/mount`, `api.requestMount` and the settings: never `/`, nor a home or a folder that holds one. The home is the session's and the user's own; it counts by its real path, through links, and by both paths macOS shows a folder at. The other mounts of the list are mounted. What else `/mount` refuses (`~/.jharness`, credential folders, folders in the workspace) is no error in the settings, as before: what is hidden there stays hidden. The settings file isn't changed; `/unmount` takes the entry out |
| Links | A link that leads to the workspace or to a folder above it hides nothing from processes, wherever it stands. Nor does one to a folder of the system's programs or of what they load (`/bin`, `/sbin`, `/lib`, the same in `/usr`, Debian's `/usr/lib/x86_64-linux-gnu`, `/nix/store`; on macOS `/System/Library` and `/dev` too), or to a folder that holds one: without them nothing starts. Any other link hides what it leads to, as before: a file or folder inside these folders, where NixOS keeps projects' own files and macOS the user's, and `/usr/local`, `/etc` and `/opt` |
| Unreadable folders | A read, a write, an edit, a move and a delete say `A wasn't read, as the folder B can't be read` (written, moved, deleted). A file that is really gone or really was swapped is said as before |
| Hidden files | A refusal for a hidden file still names neither it nor its folder |
| Events | No new type: the notice is a `session.log_notice`, which the terminal, the browser and `-p` show |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `files.mounts` with the home, a folder that holds it, `/`, or a link to one of them, in the user's settings or a trusted project's: not mounted, one notice names the path and the reason, the session starts, the other mounts work; `/mount` refuses the same folders |
| AC-02 | With a deny-listed link to the workspace, to the folder above it, to one further up, to `/` or `/usr`, also in a denied folder, processes run and see the workspace's ordinary files, and its deny-listed files stay hidden |
| AC-03 | A deny-listed link to anything else hides what it leads to, as before |
| AC-04 | `readFile`, `readBytes`, `writeFile`, `editFile`, `moveFile` and `deleteFile` of a file in a folder that can't be read say that, and change nothing. `stat` answers where the folder can be entered, and says it otherwise. What is known to be missing is still said to be missing |
| AC-05 | One test asks the calls, the result filter, a real process, `rg`, the search without it and git about one set of files, and fails when two places differ without a reason written in it |
| AC-06 | The existing tests of the deny list, the build folders, the races and the canary pass with their assertions unchanged |
| AC-07 | The user guide says the above |

## What remains

| Limit | Why |
| --- | --- |
| A folder in which the home is mounted a second time (a bind mount) is mounted | Finding that takes a look at every mount of the machine; the home's credential files and `~/.jharness` stay hidden there |
| A denied link to a single library, or to one package in `/nix/store` that every program loads, still stops builds | It can't be told from a file that somebody means to hide, and hiding goes first |
| `listFiles`, `grep` and git say of a closed folder what `rg` and git say of it | They look at many files, and say that they couldn't look into all |

## Out of scope

- A deny-listed link and the file it leads to as one (D-257): the next spec.
- One check for every word of git's (spec 235).
