# Spec 197 — A child's root from an allowlist

Status: Draft · Phase: After v0.1 · Created: 2026-12-16

## Summary

Spec 194 keeps a bubblewrap child from the Unix sockets of services outside the sandbox by emptying `/run` and binding
`/dev/null` over every socket the host's `/proc/net/unix` lists when the child starts. Review found four ways past the
listing (F-08 to F-11): a socket moved after binding, bound after the child started, bound in another network namespace,
or listed under another mount's path. A read-only view of `/` shows them all. This spec builds the child's root from an
allowlist instead: the system folders, the toolchain folders of the run, the workspace, the run's grants and its temp
folder. A socket outside those folders isn't in the child's root, so it can't be reached however, whenever and wherever it
was bound. The listing-based covers stay for the folders inside the allowlist (Q238).

## Roadmap items

- On Linux a child's root is built from an allowlist instead of `/` read-only, so sockets bound outside the allowed folders are out of reach whenever and wherever they were bound; the listing-based covers stay for the folders inside; the F-09 to F-11 tests drop their known-gap skip and fail hard (D-226, D-227, Q238, spec 197)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | A trusted project's build or a user's MCP server can't reach a service's socket outside the sandbox, even one bound after it started, in a container or through another mount | User, 2026-12-15 (Q238) |
| — | Builds, git, language servers and MCP servers keep working, wherever their toolchain is installed | Lead, 2026-12-16 |
| — | When a tool fails because a folder it needs isn't in its sandbox, I see which folder and the setting that adds it | Lead, 2026-12-16 |

## Design

| Part | Choice |
| --- | --- |
| Root | bubblewrap's own empty root in place of `--ro-bind / /`, read-only once set up (`--remount-ro /`). `/dev`, `/proc`, a private `/tmp` and an empty `/run` as before; `/sys` read-only |
| System folders | Read-only when they exist: `/usr`, `/bin`, `/sbin`, `/lib`, `/lib32`, `/lib64`, `/libx32`, `/etc`, `/opt`, `/nix`, `/gnu`, `/var/lib/ca-certificates`. A host link (merged `/usr`'s `/bin`, `/var/run`) stays a link |
| Toolchain folders | Found for each run, read-only: the program's folder, each `PATH` entry of the run's environment, other environment values that are an absolute path (`JAVA_HOME`), and the existing paths among its arguments (a folder as is, a file with its folder). A folder named `bin` brings its parent (the toolchain's prefix: nvm's `versions/node/vN`, an SDKMAN candidate, `~/.local`). Links on the way are followed hop by hop and put back as links, so `~/.sdkman/candidates/java/current/bin` works |
| Trust (review A1 of PR #308) | Only the host and the user add folders: the host's `PATH` and environment, shipped tools, the user's tool files, settings and servers. A trusted project's tool file (its arguments and environment), the model's field values and the `#!` line of a program in the workspace add none; what they name is seen only inside the workspace, a grant or a folder already there, and gets no bind back under `/tmp` or a runtime folder (review R1) |
| Home defaults | Read-only when they exist: `~/.gitconfig`, `~/.config/git` (git's identity and ignores), `~/.rustup` (rustup's toolchains behind `~/.cargo/bin`), `~/.local/lib` (Python's user packages) |
| Never bound | `/`, `/tmp` and the home or any folder above them, and any folder above the session's temp folder; a parent that would be one of them falls back to the path itself. Paths under `/tmp` and the runtime folders stay with spec 101's and 194's rules (named ones bound back, sockets never) |
| Settings | `processes.readable`: more folders or files every child may read, `~/PATH` or absolute (at most 64; not `/`, the home, a folder above it or `~/.jharness`, by any spelling or link; a hidden path named there stays hidden). A user's own tool file's `reads` may now name any `~/PATH` too, read by that tool alone; only an entry that is or lies in a hidden path, as written and through no link below the home, reads it back (review A2); a tool whose entry lies in, or holds, a folder any child may write isn't loaded (review R2) |
| Kept rules | The hidden home paths and deny-listed workspace files (specs 177, 186), the empty `/run` with NixOS's links and `resolv.conf`'s target (spec 194), the callers' folders, the workspace's read-only `.jharness`: each applied after the allowlist, as before |
| Socket covers | Spec 194's covers stay, now only for sockets inside a folder the child sees; a socket outside the allowlist needs none. `/nix/var/nix/daemon-socket` is empty (review A5); naming it in `processes.readable` keeps the folder, but its listed socket stays covered, as every socket but the proxy's, so the daemon stays out of reach (review R4) |
| Unlisted folder | A failed run whose output names an existing host path outside the run's folders gets a `process.unlisted` event (`executable`, `paths`, `setting`), never the home, a folder above it, a hidden path or `~/.jharness`; a build's result gets a fixed `hint` naming `processes.readable` and no path (review A3) |
| macOS | No change: Seatbelt's profile stays as is; non-hidden `reads` entries change nothing there |
| Gap tests | `HostSocketsTest`'s F-09, F-10 and F-11 tests fail hard; `ESC-09` adds a socket bound after the child started |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A bubblewrap child's root holds only the allowlist: a real child can't see a host folder outside it (a test folder, `/home` but for allowed folders, `/var/lib`, `/srv`), can't write its root, and still runs bash, Python, git and the JDK. |
| AC-02 | A socket outside the allowed folders can't be reached: bound after the child started (F-09), in another network namespace (F-10), through another mount (F-11), and by relative path or moved (F-08); the three `HostSocketsTest` tests fail hard on the old code and pass on the new. |
| AC-03 | Toolchains outside the system folders work: a program behind a `bin` folder whose parent holds its libraries, a `PATH` reached through links (`current`), `JAVA_HOME`, a file argument's folder; never `/`, the home or `/tmp`. |
| AC-04 | `processes.readable` adds folders to every child's root and refuses bad entries; a user tool's `reads` may name a non-hidden `~/PATH`, read by that tool alone. |
| AC-05 | Every spec 177 hidden path, deny-listed file and read-back, and every spec 194 rule (empty `/run`, kept links, covers inside allowed folders, the proxy socket, the cap) still holds: the existing tests pass unchanged or with the allowlist named. |
| AC-06 | A run that fails naming a host path outside its folders gets `process.unlisted`; a build's result gets a `hint` naming `processes.readable` and no path. |
| AC-07 | Git, Maven, Gradle, npm, the proxy route and `ESC-09` pass on Linux; the macOS sandbox and security suites pass unchanged; a child's start time and a native `--version` stay within the perf gate (measured before and after). |
| AC-08 | `docs/threat-model.md` (F-08 to F-11 fixed, T-67), `docs/user-guide.md`'s sandbox section and settings, D-227 and the roadmap say so. |

## Out of scope

- macOS: Seatbelt already refuses Unix socket connections.
- Sockets inside the allowed folders (the workspace, a toolchain folder, a grant) that the listing misses: they stay reachable, recorded as a gap.
- Filtering what a reachable service may be asked.
- Windows.

## Dependencies and assumptions

- No new dependency. bubblewrap 0.4 or later (`--remount-ro`, `--symlink`), as before.
- Tools read nothing they need outside the system folders, their own prefix, the home defaults and their grants; what they do read is added through `processes.readable`.
