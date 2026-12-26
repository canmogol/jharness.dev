# Plan 236 — One list of linked files, and small fixes

Spec: `spec.md` · Status: In progress · Created: 2026-12-26

## Approach

- A regression test for each fix first, run red.
- The list goes beside today's classes. The walk, the searches and the lists of home places stay where they are.
- One check for a mount of the home, asked by `/mount` and at a start.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new dependency or process type | Yes |
| II Host owns side effects | Unchanged | Yes |
| III Untrusted | No isolate change | Yes |
| IV No shell | No new process | Yes |
| V Proxy | Unchanged | Yes |
| VI Strings | Unchanged | Yes |
| VII Safe by default | Hides nothing less, but for a link that hid the whole workspace and so stopped every process; its denied files stay hidden one by one. A mount of the home is refused | Yes |
| VIII Events | No new action; the refused mount is told by an event that exists | Yes |
| IX Native first | Plain JDK; the open that follows no link is the one `api.readFile` uses | Yes |
| X Tested | Each fix has a test that failed first; the list is tested with entries, though nothing fills it yet | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| `LinkedFiles` | `jharness-security`: `add(Path)`, `holds(Path)`, `paths()`. No more than the wiring needs; which link leads to a file comes with spec 237 |
| Asking it | `FilePolicy.hidden`, `guard` (the path as given and the real one) and `keepsFolder`. A new constructor takes the list; the old one makes an empty one |
| Hiding it | `ChildSandbox.Policy` carries it, also when `detect` makes the paths real; `WorkspaceHides` adds it to the targets of denied links before `result`, so the same rules hold for both |
| One for a session | Made in `Session.build` before the sandbox, given to the sandbox's policy and to the file policy |
| One policy | `InstructionFiles.read` and `one`, and `FolderInstructions`, take the `FilePolicy` |
| Opening | `CheckedFiles`: `HostApi`'s open of a checked path, in the workspace or its mount, moved out for `InstructionFiles` and `Mentions` |
| A link to the workspace or above | `WorkspaceHides.hidesNothing`: one question, `RealPath.names(workspace)` against the target, for links in open and in denied folders and for the list |
| Mounts | `MountStore.tooWide`: whether a folder is `/`, a home or one that holds it, asked by `check` and by `Session.build`, which mounts the rest and publishes the notice. Nothing else puts a mount from the settings into the file policy, so a refused one can't come back in the session |
| The agreement test | `jharness-process`, beside `DenyListAgreementTest`: a row for each file with one answer for each place, and a reason where they differ |

## What can go wrong

| Case | Answer |
| --- | --- |
| A path is asked about while the walk of a process adds others | The list is a concurrent set that only grows. An answer is from before or after an entry, never of half of one |
| A subagent, hook, command or plugin has another list | They get the session's `FilePolicy` object; a test asks through a subagent |
| A resumed or forked session | A new run with a new, empty list. Nothing of it is saved |
| The sandbox's policy is copied (`real`, `withReadable`) and loses the list | Each copy hands it on; a test asks after `detect` |
| The list holds the workspace or a folder above it, and so blinds the agent or stops processes | The walk skips such a path. Nothing else adds to the list |
| A listed link in a chain is changed to lead elsewhere | Its own name is on the list and is asked about as given; the new target is on it after the next walk (spec 237) |
| A listed file is gone, or in a folder that can't be opened | Only what is known to be gone has nothing to hide. The walk doesn't look into build folders and `.git`, so each listed path is looked up by itself, from the top and through its links; where access is refused, or an error leaves open whether it is there, the last folder that can be seen is hidden whole. A name that a folder, listed whole, doesn't have leads nowhere, whatever the error was (a name that is too long). If that were the workspace or a folder above it, nothing runs. Links the walk finds are treated as before |
| More than 2,000 hidden paths | The list's paths count like others, and the run is refused as now |
| A tool's `reads` names a listed file | As for the target of a denied link: a path that `files.deny` names as written and `reads` gives back wins |
| macOS shows a folder at two paths | Everything on the list and every path asked about goes through `RealPath`; the check for the workspace asks for both names |
| Another spelling on a disk that ignores case | Names compare by `Spelling.key`. On Linux a second file whose name differs only in case is then hidden from the agent too, as for the home's hidden files |
| `AGENTS.md` is a link | The policy resolves it first, and the file it leads to is opened. Only a link that appears after the check is refused |
| An instruction file lies in a folder that may be entered but not listed | It could be read by path; opening folder by folder needs to read each one. It is refused, as by `api.readFile`, with a message that names the folder; writes, moves and deletes there say the same |
| `AGENTS.md` is a link to a file in a mounted folder, and the session's policy knows the mounts | Refused as before: an instruction file is asked for by its path in the workspace, and a link out of the workspace is refused wherever it leads |
| The session's policy keeps what the disk said for a second, where the one made for each read asked anew | Only for homes shown at another path; the real path is asked for each time |
| A FIFO is swapped in, and the read never ends | The open doesn't block (spec 203) |
| The file grows between its size and its read | The size is taken from the open file, and no more than the limit is read |
| `files.mounts` names the home through a link, in another case, or by a path that shows it again | The real path is compared, and the disk is asked whether it is the same folder as the home or one above it |
| The home doesn't exist, or can't be read | Its path as written is compared; a session needs its home anyway |
| Someone works with a mounted home today | The notice says what to do: mount the project folders in it. Nothing in the settings changes |
| A test mounts a home on purpose | `FilePolicy` still can; only a start and `/mount` refuse it |
| Native Image | No reflection, no resources, no new native call |

## Checks

- [x] Tests of the touched modules on Linux, then the full verify
- [x] `spotbugs`, unused code, formatting, testing docs
- [ ] CI green, Linux and macOS
- [ ] On a Mac: the agreement test, a denied link to the workspace, a mount of the home by either path

## Risks

| Risk | Response |
| --- | --- |
| The agreement test depends on what a disk can hold | Files whose names differ only in case are made only where the disk keeps them apart |
| The wiring is never used in practice before spec 237 | The tests put entries on the list and ask every place |
