# Plan 212 — Keep the agent out of the JHarness home

Spec: `spec.md` · Status: Done (D-248) · Created: 2026-12-20

## Approach

- Check the handed-over research against the code (spec, What was checked): `--home`, every `FilePolicy` caller,
  `MountStore.check`, `ChildSandbox`'s hidden list, bubblewrap arguments and Seatbelt profile, git's switch and pull.
- One guard in `FilePolicy`, used by every path call; `MountStore` asks it too.
- In the OS sandbox only what was missing: the user's own folder with `--home`, and a read-only empty folder on Linux.
- Tests first, through `FilePolicy`, the api (a temporary home as the workspace, its child and grandchild) and real
  sandboxed children; each seen failing on master's code.

## Design

| Piece | Where |
| --- | --- |
| JHarness folders, matching, the guard | `FilePolicy.jharnessFolders`, `jharnessFolder`, `under`, `guard`; called from `read`, `write`, `stage` (and so `delete`), `hidden` |
| Session home | `Session.open` passes `home` to `FilePolicy` |
| Mounts | `MountStore.check` |
| OS sandbox | `ChildSandbox.Policy.forSession` (the user's `~/.jharness`), `bubblewrapArgs` (`--remount-ro` of each JHarness folder's empty folder, after every bind; refused when `replaceableLinks` finds a link on the way to a JHarness folder in a writable folder), `seatbeltProfile` (the `.jharness` write deny as written and resolved; `file-write-unlink` denied on those links), `jharnessFolder` |
| Review fixes (PR #343) | R2: `InstructionFiles.read` and `FolderInstructions` take the home, `FilePolicy`'s 3-argument constructor is gone. R3: `RipgrepSearch.listFiles` without `--no-messages`, lines sorted into paths, messages about entries and errors. R4: `PlainFiles.openForReading`, `save`, `remove`, used by `HostApi` (`open`, `change`, `remove`, `currentText`); `Reads` reads from the opened channel |
| Tests | `FilePolicyTest`, `JharnessHomeApiTest` (new), `MountsTest`, `ChildSandboxTest` |
| Docs | `docs/testing/threat-model.md` (T-10, T-11, T-20, F-22), `docs/user-guide.md`, `product/decisions.md`, `product/roadmap.md` |

### Rejected alternatives

| Option | Why not |
| --- | --- |
| Refuse to start in the home folder, a folder above it, or `/` | The user's decision covers those workspaces, so they keep working (option 1) |
| Add `.jharness` to the deny list | Deny globs match workspace-relative names and follow no link, so a linked `~/.jharness` isn't caught; a glob for every `.jharness` would also deny every project's own configuration folder, which the agent may read |
| Exclude the folder from git's reads with `:(exclude)` pathspecs | JHarness's git runs with `--literal-pathspecs`, which turns pathspec magic off; changing that hardening is bigger than this spec (spec Q-1) |
| Compare case-sensitively on Linux | Two rules for one check; refusing `~/.JHARNESS` on Linux costs nothing real |

## Regression runs

| Run | Result |
| --- | --- |
| The new `FilePolicyTest` cases on master's `FilePolicy` (with stub methods so they compile) | 5 of 5 fail: reads of `.jharness/secrets` and the rest go through |
| `ChildSandboxTest#aChildCant…` on master's `ChildSandbox`, Linux | both fail: with the workspace at the home the sandbox is unavailable (`bubblewrap did not stop a write outside the workspace`); with it above the home, children write into the empty folder over `.jharness` |
| `ChildSandboxTest#theUsersOwnJharnessFolderIsHiddenWithAnotherHome` on master | fails: not in the hidden list |
| `ChildSandboxTest#aChildCantReachALinkedJharnessFolderInAHomeWorkspace`, first build | failed: `bwrap: Can't bind mount … on …/home/.jharness` (the read-only bind of the workspace's `.jharness` onto a link); fixed by binding where it leads |
| `JharnessHomeApiTest` on CI, macOS | failed: `listFiles` with `glob: '**/*'` in a home workspace, `rg failed` (exit 2: the denied `.jharness`); `SearchTest#anUnreadableFolderLeavesTheRestListed` reproduces it on Linux with a mode-000 folder and fails on master; `RipgrepSearch.listFiles` now keeps the paths listed |
| Review R1: `ChildSandboxTest#aLinkedJharnessFolderCantBeReplaced…` with the fail-closed check skipped, Linux | both fail: the child's `rm`, `mkdir` and planted `settings.json` replace the link on the host |
| Review R2: the new `InstructionFilesTest` and `FolderInstructionsTest` cases before the home was passed | both fail: the linked `AGENTS.md` is loaded |
| Review R3: `SearchTest#anRgErrorFailsTheListing`, the `truncated` check | fail: the glob error came back as a file, the partial listing as whole |
| Review R4: `PathSwapApiTest` on the by-path reads | fails: `readFile` returns `MARKER-SECRET` |
| Re-review R5: `ChildSandboxTest#aLinkFurtherAlongALinkedJharnessFolderCantBeReplaced` before the change | fails: no link found, the sandbox runs |
| Re-review R8: `ChildSandboxTest#aLinkReachedInAnotherCaseIsFound` before the change, CI macOS (dff67747) | fails: `replaceableLinks` returns `[]` |
| Re-review R6: `ChildSandboxTest#aMissingUsersJharnessFolderCantBeMade` before the change | fails: the sandbox runs |
| Re-review R7: `SearchTest#aFileNameWithANewlineIsOneFile` before the change | fails: `a` listed instead of `a\nb` |
| All of them on this branch, Linux | pass |

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No new binary, process type or runtime | Yes |
| II Host owns side effects | Host code only; fewer side effects reachable | Yes |
| III Untrusted | No isolate, policy, engine or context change; no limit removed | Yes |
| IV No shell | `ProcessRunner` unchanged; only one more bubblewrap argument | Yes |
| V Proxy | No network | Yes |
| VI Strings | No boundary change | Yes |
| VII Safe by default | Tighter: the JHarness home is out of reach in every permission mode, approved or not | Yes |
| VIII Events | No new action; refusals are the existing `api.call` errors | Yes |
| IX Native first | No dependency, no reflection | Yes |
| X Tested | Regression tests first, each failing on master; `ThreatModelTest` | Yes |
| XI Spec first | Every task names its criteria | Yes |

## Checks

- [x] `mvn -B -ntp -pl jharness-security,jharness-process,jharness-sandbox,jharness-agent -am verify`
- [x] `ThreatModelTest`
- [ ] macOS: `ChildSandboxTest`, `SearchTest`, `FilePolicyTest`, `JharnessHomeApiTest`, `PathSwapApiTest`, `MountsTest` (the lead runs them on the Mac)
- [x] CI green
