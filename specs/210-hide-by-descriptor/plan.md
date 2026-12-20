# Plan 210 — Hidden workspace files that a child can't move out of sight

Spec: `spec.md` · Status: Done (D-247) · Created: 2026-12-19

## Approach

- Read F-13, F-14, F-15, T-20, T-26, specs 177, 186, 197, 201 and 203, D-242, `ChildSandbox` (the hide binds,
  `deniedInWorkspace`, the Seatbelt profile) and bubblewrap 0.11's source (`--block-fd`, `--info-fd`, the order of
  setup).
- Prototype each option on the VPS (Ubuntu 26.04, kernel 7.0, bubblewrap 0.11.1) and on macOS 27.2 before choosing
  (proof runs below).
- The design that holds (P) changes what children may do; the user chose it (D-247, Q258).
- Regression tests first, through the real `ChildSandbox` and `ProcessRunner` (`HideRaceTest`), seen failing on master's
  code; then the pins, the walk rules and the Seatbelt denies.

## Proof runs

Scripts and scratch folders under the agent's cache folder, not committed.

| Run | Result |
| --- | --- |
| W-1 on Linux: a host loop runs the review's `mv secrets s2; ln -s decoy secrets; ...; mv s2 secrets` while 300 bubblewrap runs with JHarness's hide bind (`--bind ws ws --ro-bind standIn ws/secrets/prod.key`) cat the key | 74 of 300 read `SECRET` |
| V against W-1: the same runs with `--block-fd` and `--info-fd`; JHarness waits until `/proc/<pid>/root` is the read-only new root, walks it from there with `O_PATH | O_NOFOLLOW` comparing each folder's device and inode with the host's, checks the leaf is the stand-in, then writes the byte or kills the child | 0 of 300 read it, 255 refused; with no attacker 0 of 50 refused; median wait for bubblewrap's setup 3 ms |
| W-2: `ChildSandbox.deniedInWorkspace`'s visitor (`*.key` hidden, failures skipped) walks a workspace while a loop renames `z/secrets` to `a/secrets` and back | the key missed in 1871 of 2000 walks |
| W-3: the same walk while a loop flips `secrets` between mode 000 and 755 | the key missed in 1304 of 2000 walks |
| P on Linux: a child with `--bind ws/secrets ws/secrets` and the stand-in over `ws/secrets/prod.key` runs `mv ws/secrets ws/s2`; then `unshare -rm` | `Device or resource busy`; `unshare: Operation not permitted`. `chmod` of the folder still works (hence the walk rule) |
| W-4 on macOS: `sandbox-exec` with JHarness's rules (`deny file-read*` and `file-write*` on `subpath ws/secrets/prod.key`); the child runs `cat`, `ln`, then `mv secrets s2; cat s2/prod.key` | `cat` and `ln` refused; the `mv` succeeds and `cat` prints `SECRET` |
| P on macOS: also `deny file-write* (literal ws/a/secrets) (literal ws/a)` | renaming either folder and `chmod`/`touch` of it refused; creating a file in it, `mkdir` in it and moving a file out of it work |

Findings that matter for either design:

- bubblewrap reads `--block-fd` after every mount, both pivots and dropping its privileges, right before the command, so
  a check there sees the child's final view. `--info-fd` gives the child's pid right after the clone, before setup, so V
  must wait for the new root (read-only, and not the host's root) before checking.
- The host can open `/proc/<pid>/root` of the child: it owns the child's user namespace, and Yama's `ptrace_scope` 1
  limits only attaching.
- A mount follows its folder when an ancestor is renamed in another namespace, so once a hide mount sits on the right
  file it stays there. The race is only in where the mount lands, and in what the walk sees.

## Options

| Option | W-1 | W-2 | W-3 | W-4 | Cost | Chosen |
| --- | --- | --- | --- | --- | --- | --- |
| P: pin the folders on the way (Linux self-binds, macOS literal write denies) and hide what the walk can't read | Yes | Yes | Yes | Yes | Children can't rename, remove or `chmod` those folders; on Linux `EXDEV` across their edge; more mounts per run | Yes (D-247) |
| V: `--block-fd` and a check of the child's view through `/proc/<pid>/root` | Yes | No | No | No | Every Linux run with a hidden file on spec 201's `posix_spawn` path; a race at start refuses the run; glibc before 2.34 falls back to no check | No |
| V plus the walk rule | Yes | No | Yes | No | As V | No |
| Workspace by descriptor, hide mounts below it | No | No | No | No | — | No |
| Overlay with whiteouts | — | — | — | No | Writes miss the workspace | No |
| Landlock | — | — | — | No | Can't carve a file out of a granted tree | No |
| A filtering helper or FUSE layer | Yes | Yes | Yes | Yes | New binary or process type (Articles I, IV) | No |

## Constitution check

For P (D-247).

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime: more bubblewrap arguments and Seatbelt rules | Yes |
| II Host owns side effects | Host code only; no new side effect | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed (pins count toward `MAX_HIDDEN_FILES`) | Yes |
| IV No shell | `ProcessRunner` starts the same executables the same way; only the sandbox arguments change | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Tighter: hidden files can't be moved out of sight; no approval, trust or secret change. Children lose renames of the folders on the way, as the user accepted (D-247) | Yes |
| VIII Events | No new action; a refused walk is `process.refused` | Yes |
| IX Native first | No dependency, no new native call | Yes |
| X Tested | Regression tests first, each failing on master (AC-01 to AC-03); `ThreatModelTest` | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Design (P)

| Piece | Where |
| --- | --- |
| The folders on the way, the walk rule | `ChildSandbox.hidden`, `ChildSandbox.deniedInWorkspace` (`Hidden` gets `pins`) |
| Linux binds | `ChildSandbox.bubblewrapArgs`: after the workspace, temp and grant binds, before the hide mounts; `--ro-bind` where the workspace is read-only to the run |
| macOS rules | `ChildSandbox.seatbeltProfile`: one `(deny file-write* (literal ...))` with each pin, as written and resolved |
| Tests | `HideRaceTest` (new, next to `ReadsBindRaceTest`), `ChildSandboxTest#foldersOnTheWayToAHiddenFileArePinned`, `#tooManyPinsRefuseTheRun`, `#anUnreadableFolderIsHiddenWhole` |
| Docs | `docs/testing/threat-model.md` (T-20, F-15 to F-18, the late-file note), `docs/user-guide.md` (the deny list), `product/roadmap.md` |

## Regression runs

| Run | Result |
| --- | --- |
| `HideRaceTest` on master's code (commit `Add the F-15 hide race regression tests`), Linux | W-1, W-2, W-3 and the cost test fail: runs read `SECRET-KEY`; the pinned folder moved. W-4 passes on Linux (the mount moves with the folder); it is the macOS case |
| The same on this branch, Linux | all pass |
| `HideRaceTest` on master's code, macOS (AArch64) | all 5 fail: W-1 to W-4 read `SECRET-KEY` (W-1 too, since Seatbelt follows the planted link's path), the pinned folder moved |
| `HideRaceTest`, `ChildSandboxTest`, `ReadsBindRaceTest`, `HiddenSettingsTest` on this branch, macOS | pass (10 skipped: Linux only) |
| First build: W-3 still leaked | the walk dropped a file it had listed when its folder turned unreadable before the check (`Files.exists` false), and the bind loop skipped a hidden file it couldn't look at; both fixed (spec, The walk) |

## Review of PR #336

| Finding | Change | Test, failing before the change |
| --- | --- | --- |
| F1 | A hidden path in a writable folder that can't be looked at when the binds are made, with no pinned folder to hide, refuses the run | `HideRaceTest#aWorkspaceMadeUnsearchableWhileARunStartsShowsNothingHidden`, `#aGrantMadeUnsearchableWhileARunStartsShowsNothingHidden` (Linux) |
| F2 | macOS: `deny file-clone` of each hidden path and every folder above one | `HideRaceTest#aChildCantCloneAFolderThatHoldsAHiddenFile` (macOS) |
| F3 | Threat model: on Linux only rename and removal are refused; `chmod` only on macOS | — |
| F4 | Threat model F-19: children started before a deny-listed file existed | — |
| F5 | User guide: npm and pnpm, branch switches, `rm -rf` | — |
| F6 | Read-backs count toward the cap; the deep-nesting refusal noted in F-15 | `ChildSandboxTest#readBacksCountTowardTheCap` |
| N1 | macOS: `file-write-unlink` denied on the workspace, the run's temp folder, each grant and the user temp folder themselves (literal), so none can be renamed or removed; threat model F-21. A deny of all of `file-write*` made `access(W_OK)` fail and Gradle refused the project folder, so pins too now deny only `file-write-unlink` and `file-write-mode` | `HideRaceTest#aChildCantMoveTheWorkspaceOrAGrantOutOfSight` (macOS; passes on Linux, which refuses with `EBUSY`); `HideRaceTest#aPinnedFolderStillTakesFilesButDoesntMove` now checks `test -w`; `BuildToolsTest#gradleRunsInTheSandbox` failed on macOS with the first version |
| N2 | The walk's and the bind's refusals say a running process may be changing the folder's permissions and point at `/processes` | `ChildSandboxTest#refusalsForAnUnreadableFolderPointAtRunningProcesses` |
| N3 | `HideRaceTest.race` runs a control run with no attacker first, and needs 5 runs under the attack that weren't refused | — |

## Checks

- [x] `mvn -B -ntp verify -pl jharness-process,jharness-testkit -am`; `spotbugs:check` on those
- [x] `ThreatModelTest`
- [x] The race tests on macOS
- [x] CI green
