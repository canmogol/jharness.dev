# Spec 230 — One folder at two paths, one name in two spellings

Status: Done · Phase: Before 0.0.4 · Created: 2026-12-24

## Summary

Two gaps in what JHarness takes for the same file, found by the 0.0.4 release test on macOS.

| Finding | Now |
| --- | --- |
| F-M31: macOS shows the folders of its data volume at two paths, neither of them a link | Both paths are one to every rule: the workspace, mounts, the home's hidden files, what processes can't read |
| F-M32: a branch can add a name that the disk takes for one that is there, spelled another way | `switch` and `pull` are refused when that would remove a `.jharness` or lose uncommitted changes |

## Roadmap items

- The two paths macOS shows a folder at are one to JHarness; `switch` and `pull` see names the disk takes for one (F-M31, F-M32; spec 230, before 0.0.4)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | What JHarness hides stays hidden, however a path to it is written | D-248, D-250 |
| — | A branch the agent switches to never takes my uncommitted work or a `.jharness` with it | D-041, D-263 |

## Design

| Piece | What it does |
| --- | --- |
| One form | `RealPath`: links resolved, then the prefix `/System/Volumes/Data` taken off when the short path is the same file and no link. Of a path that isn't there yet, its longest existing part decides. What only the volume has (`/System/Volumes/Data/mnt`), what is another folder at the short path (`.../usr`), what the short path only links to (`.../home`) and other volumes keep their path |
| Paths without a form | macOS keeps a few names at the top of the disk for itself; a path that starts with one can stand for any other. Every way in refuses it, before links are resolved and after: calls, mounts, `files.mounts`, `processes.readable`, tool files, `PATH`, a server's edits. With such a `--cwd`, `--home` or home JHarness ends with a plain message. A denied link whose resolved path starts with one stops processes until it is gone |
| A folder known by the disk | A hidden place, the home and what holds it are also recognised by what the disk says a folder is, on every system, so another path to one, a bind mount say, is refused or hidden from the agent's calls too |
| Where it is used | Whatever becomes a workspace, a mount, a home or a hidden place, or is compared with one (`plan.md` lists every place). On Linux only the line above changes anything |
| Hidden places | `~/.jharness` and the home's credential places are known by both paths, so a folder above the volume, such as `/System`, is known to hold them too |
| The workspace | `--cwd` by either path gives the short one, and the agent's absolute paths may have either form. With the volume itself or a folder above it as the workspace, files keep the names they have there |
| Trust, session logs, saved approvals | Their keys are the short path. An answer or log saved under the long one is no longer found, so the trust question comes again; none covers another folder than before |
| Mounts | `/mount`, `/unmount`, `api.requestMount` and `files.mounts` take either path and keep the short one. A folder that holds the home by either path is refused as before |
| Processes | The Seatbelt profile names the workspace, its deny-listed files and the hidden places by the short path, which is the one Seatbelt compares. No program from the workspace runs because `PATH` names it by the other path. At the start Seatbelt is asked whether a rule for each of these folders keeps a process out; when one doesn't, no process runs and the reason is said |
| Names on this disk | Before `switch` (with `update` too) and `pull`: the names the target adds are compared with the index's by `Spelling.key`, folder by folder. When one spells the place of an entry another way (the entry, a folder above it, or a file where it needs a folder), the disk is asked whether the two are one there. So on a disk that tells them apart nothing is refused |
| What is lost | An entry in a `.jharness`; one with uncommitted changes, staged ones and a file only marked to be added included; one marked assume-unchanged or skip-worktree, as git doesn't say whether it changed. Only when it is on the disk. The whole repository counts |
| The refusal | Names the file that would be lost and both spellings, and leaves it to the user. A name the agent may not see isn't given |
| Lists of any length | Of the added names a hash each is kept; over 10,000 entries that would be lost refuse the call. A list that fails, is cut or runs out of time refuses it too (spec 229) |
| `restore` and the other operations | Unchanged: `restore` already leaves a file alone when something else than a plain file is at its place, and saves what it replaces for `/undo`; `add`, `commit` and `restore` with `staged` change no file; `switch` with `create` stays on its commit; `clone` makes a new folder |
| Events | No new action |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | With `/`, a folder above the home, the home, or a project as the workspace, given by either path, no file call, listing, search or git call reaches `~/.jharness`, the home's credential places or a deny-listed file by either path, before the file exists and after, through links and in any spelling |
| AC-02 | The same for a mount of the home by either path; `/mount` and `api.requestMount` refuse the home, what holds it, hidden places and the workspace's folders by either path; `/unmount` and settings take either |
| AC-03 | A project opened by either path has one root, one trust answer, one log folder and the same rules; no `.jharness` in it can be written |
| AC-04 | On macOS a sandboxed process of such a project, or with a home given so, can't read the hidden files or write `.jharness` by either path, and can write the project's other files |
| AC-05 | Folders only the volume has, or with another folder at the short path, work by their own path |
| AC-06 | `switch`, `switch` with `update` and `pull` are refused when a name the target adds takes the place of a tracked file or folder spelled another way on this disk and a `.jharness` or uncommitted changes would go; nothing changes, and the error names both |
| AC-07 | Without anything to lose, and on a disk that tells the names apart, they run |
| AC-08 | A check that gets no answer refuses the call |
| AC-09 | `restore` takes nothing of another spelling with it |
| AC-11 | A path that starts with a name macOS keeps for itself, or leads to one, is refused at every way in, and starts no session and no process; a hidden place or the home reached by a path nobody listed is recognised by the disk |
| AC-10 | User guide, threat model and security suites say it |

## What remains

| Gap | Why, and what to do |
| --- | --- |
| Sessions, saved approvals and checkpoints of a project that was opened by the long path are not found any more | They are under the long path's key in `~/.jharness`; `jharness log PATH` still shows such a log |
| On Linux a process can read the home's hidden places by a second path, when the workspace is a bind mount of the home | Bubblewrap hides them by path. Only an administrator can make such a mount |
| A process's own rules name a denied link's target by its path; a target reached by a second path nobody listed isn't recognised there | No such path is known. The home and the project are checked with Seatbelt itself at the start |
| With the data volume itself, or a folder above it other than `/`, as the workspace, processes can't write there | Seatbelt compares the short paths, which aren't in that workspace |

## Out of scope

- One trust answer and one log folder for a second path that a user makes (a bind mount on Linux): only the home and the hidden places are recognised there.
- Two spellings that both came with a commit and lose nothing: git leaves one of them on such a disk.

## Dependencies and assumptions

- Measured on macOS 27.2.1 with git 2.56 and on Linux with git 2.53. No new dependency, binary or process type.
