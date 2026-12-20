# Spec 210 — Hidden workspace files that a child can't move out of sight

Status: Done · Phase: After v0.1 · Created: 2026-12-19 · Decision: D-247

## Summary

On Linux a deny-listed workspace file (`*.key`, `*.pem`, `.env*`, `files.deny`) is hidden from a child by a mount over
its path, made by bubblewrap inside the writable workspace (spec 177). A child that sees `secrets/prod.key` hidden can
run `mv ws/secrets ws/s2; ln -s decoy ws/secrets` and put the folder back later; a child that starts in between gets its
hide mount on `decoy/prod.key` and reads the real file (threat-model gap F-15, found in the review of PR #334).

Working on this spec found two more ways in, both through the deny-list walk that runs before every child starts, and a
worse form of the gap on macOS:

| ID | Way in | Platform | Measured (plan, proof runs) |
| --- | --- | --- | --- |
| W-1 | The review's race: the hide mount lands where a planted link leads | Linux | 74 of 300 runs read the key |
| W-2 | A child moves a folder that holds the file back and forth while another run's walk lists the workspace; the walk misses the file and nothing hides it | Linux; macOS runs the same walk | the walk missed the key in 1871 of 2000 walks (Linux) |
| W-3 | A child flips a folder that holds the file between mode 000 and 755; the walk can't list it, skips it, and nothing hides the file | Linux; macOS runs the same walk | the walk missed the key in 1304 of 2000 walks (Linux) |
| W-4 | One child alone: `mv secrets s2; cat s2/prod.key`. Seatbelt denies the path it was given, and the file has a new path | macOS | the key is read every time |

A post-setup check (below, design V) closes W-1 without changing what children may do, but not W-2, W-3 or W-4. What
closes all four is to make every folder on the way from the workspace to a hidden file immovable inside every child, and
to hide whatever the walk can't read. That changes what children may do: a child can no longer rename or remove those
folders (nor `chmod` them on macOS), and on Linux a file renamed or hard-linked across such a folder's edge gets `EXDEV`. The user
accepted that trade-off (D-247, Q258), and this spec builds it.

## Roadmap items

- Hide deny-listed workspace files by descriptor, so a sandboxed child can't move a hidden file's folder and plant a link between runs (threat-model gap F-15; after spec 201)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A build or background process the model starts can't rename folders so that a later run reads my `.env` or keys | Threat model F-15 |
| — | On macOS a child can't reach a hidden file by moving its folder | This spec (W-4) |

## Design (P, pinned folders; D-247)

| Piece | What it does |
| --- | --- |
| Which folders | Every folder strictly between a writable root (the workspace, the session's temp folder, a grant) and a path the run hides or reads back there. Each once, as the walk found it (no link below the root, as spec 177 already requires) |
| Linux | Each such folder is bound onto itself (`--bind D D`, or `--ro-bind D D` where the workspace is read-only to the run), after the workspace's bind and before the hide mounts. In the child's mount namespace it is then a mount point, and the kernel refuses a rename or removal of it (`EBUSY`), from that namespace and any it makes. Measured: `mv ws/secrets ws/s2` gives `Device or resource busy`; nested user namespaces are refused already |
| macOS | `(deny file-write-unlink file-write-mode (literal D))` for each such folder (all of `file-write*` would make `access(W_OK)` fail, which Gradle checks). Measured: renaming it or its parents and `chmod` are refused; creating, writing and moving files inside it still work |
| The walk | A folder it can't list is hidden whole (an empty folder on Linux, denied on macOS); an entry it can't read the type of hides its folder; a file it listed is kept even when it can't be checked again; a hidden file that can't be looked at when the child starts hides its pinned folder. The workspace itself can't be hidden, so a walk that can't read it refuses the run. Before, all of these were skipped (W-3) |
| Why it holds | A hidden file and its folders can only be moved by a process in whose view they are not pinned. Every child that started while the file existed pins them; one that started before the file existed doesn't hide it either, so it reads the file directly today (recorded, out of scope). The bind of each pin goes by path, but no child can move a pinned folder while it is made |
| Limits | Pins count toward `MAX_HIDDEN_FILES` with the hidden and read-back paths (Q-3, review F6) |
| Fail closed (review F1) | A hidden file directly in a folder the run may write (the workspace's root, a grant), which can't be looked at when the binds are made, refuses the run instead of going unhidden |
| Clones (review F2) | macOS: `(deny file-clone ...)` for each hidden path and every folder above one, up to `/`, so `clonefile(2)` can't copy a hidden file to a new path |
| Events | No new action: the same `process.started`, and `process.refused` for a run the walk refuses |

### Rejected alternatives

| Option | Closes | Why not |
| --- | --- | --- |
| V: bubblewrap waits (`--block-fd`) after its mounts; JHarness reads the child's view through `/proc/<pid>/root`, checks each hidden path's folders are the ones the walk saw (device and inode, opened without following links) and that the stand-in covers it, then lets it run or kills it | W-1 only | Measured: 0 of 300 runs read the key under the race (255 refused), 0 of 50 refused without it, about 3 ms per start. But the walk before it is still raced (W-2, W-3), macOS isn't helped (W-4), and every Linux run with a hidden file moves to spec 201's `posix_spawn` path |
| Bind the workspace by descriptor (`--bind-fd`) and the hide mounts under it | Nothing | The destinations are still paths below it, looked up in the shared folder tree the other child renames |
| `--ro-bind-fd` for the stand-in | Nothing | bubblewrap checks the source descriptor, not the destination |
| An overlay of the workspace with the files whited out | W-1, W-2 | Writes would land in the overlay's upper folder, not the workspace; whiteouts need device files a child can't make |
| An empty folder over each hidden file's parent | Nothing | Also a destination path inside the workspace |
| Landlock | — | Rules only grant access below a folder; they can't take one file out of a granted tree |
| A helper or FUSE layer that filters by name | All | A new binary or process type (Articles I, IV) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Regression, written first and failing on master: child A (a long-running child) runs the review's swap in a loop while runs B start as `api.run` starts them; no B reads the key. Proof: `HideRaceTest#aFolderSwappedForALinkWhileARunStartsShowsNothingHidden` |
| AC-02 | Regression, failing on master: a child keeps renaming the hidden file's folder, or flips its mode, while runs B start; no B reads the key. Proof: `HideRaceTest#aFolderMovedDuringTheWalkShowsNothingHidden`, `#aFolderMadeUnreadableDuringTheWalkShowsNothingHidden` |
| AC-03 | Regression, failing on master on macOS: a child that renames the hidden file's folder, or a folder above it, is refused and reads nothing (on Linux it passed before too: the hide mount moves with the folder). Proof: `HideRaceTest#aChildCantMoveAHiddenFilesFolderOutOfSight`, `ChildSandboxTest#foldersOnTheWayToAHiddenFileArePinned` |
| AC-04 | A pinned folder can't be renamed; a child still creates, writes, renames and removes files and folders in it; `mv` of a file across its edge works (on Linux by copying); a folder off the way renames as before. Proof: `HideRaceTest#aPinnedFolderStillTakesFilesButDoesntMove` |
| AC-05 | A folder the walk can't list is empty to the child (Linux) or denied (macOS); one it can't hide refuses the run with `process.refused`. Proof: `ChildSandboxTest#anUnreadableFolderIsHiddenWhole` |
| AC-06 | Pins and hidden paths together over `MAX_HIDDEN_FILES` refuse the run with the reason. Proof: `ChildSandboxTest#tooManyPinsRefuseTheRun` |
| AC-07 | `docs/testing/threat-model.md` marks F-15 fixed, records W-2 to W-4 as found and fixed (F-16 to F-18), names the tests in T-20; the user guide says the trade-off where it describes the deny list; the roadmap row is ticked; `ThreatModelTest` passes |

## Out of scope

- A child that started before a deny-listed file was created: it never hid the file and can read it (the hide list is
  fixed when a child starts). Recorded in the threat model, not fixed here.
- The other read-only binds by path (F-14), and the workspace's `.jharness` bind, which is a mount point in every child
  and so can't be moved by one.
- Any change to what `ProcessRunner` may start or how it starts it.

## Open questions

All answered by the user (D-247, Q258).

| ID | Question | Answer |
| --- | --- | --- |
| Q-1 | Accept P's trade-off (inside a child, the folders on the way to a hidden file can't be renamed, removed or `chmod`ed; on Linux a rename or hard link across their edge gets `EXDEV`, which `mv` handles by copying), or build only V? | P (D-247) |
| Q-2 | P on macOS only, and V on Linux? | Not taken |
| Q-3 | Count pins toward `MAX_HIDDEN_FILES` (2000), or give them their own cap? | Toward the same cap, with the hidden paths |
| Q-4 | A folder the walk can't read: hide it whole, or refuse the run? | Hidden whole, as an empty folder |

## Dependencies and assumptions

- Spec 177 (hiding deny-listed files), spec 186 (the stand-in), spec 197 (the root allowlist), spec 201 (descriptor
  binds, which this design doesn't need).
- Linux: rename and removal of a mount point in the caller's mount namespace fail with `EBUSY` (since 3.18 only there).
- macOS: Seatbelt checks `file-write*` on the renamed path itself, not on the paths below it (measured, macOS 27.2).
- No new dependency, binary or process type.
