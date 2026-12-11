# Spec 137 — Branch in the status line

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The status line ends with the workspace's folder name, `menu.stream`. In a git working tree it adds the branch: `menu.stream (master)`, or the short commit when HEAD is detached. On by default. The host reads `.git/HEAD` itself, without a process, after the agent's git calls and every 2 seconds. Status line scripts get `s.branch` and `s.detached`, and the browser view's header shows the branch on both links.

## Roadmap items

- Status line and browser header: the git branch next to the workspace, `menu.stream (master)`, read from `.git/HEAD` without a process (D-172, spec 137)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | I see which branch I'm on next to the folder name, without running `git status` | User, 2026-12-10 ("menu.stream (master)"; on by default) |

## Line

| Case | `workspace` item |
| --- | --- |
| A branch | `menu.stream (master)` |
| A detached HEAD | `menu.stream (3714d5d)`: the commit's first 7 hex digits |
| Not a git working tree | `menu.stream`, as before |
| A name over 32 characters | Its first 31 characters and `…` |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | In a git working tree the `workspace` item shows `NAME (BRANCH)`, a detached HEAD its short commit, and outside git only the name, as in the table; it's on by default, and `ui.statusLine` without `workspace` shows neither. No separate `branch` item. |
| AC-02 | The host reads the nearest `.git` at or above the workspace without starting a process: a folder's `HEAD`, or for a `.git` file (worktree, submodule) the `HEAD` in its `gitdir:`. Only regular files are read, never through a link, at most 4 KB each; a link, a FIFO, an oversized or unparsable file means no branch. |
| AC-03 | A branch name with ESC, CSI, OSC, C1 or bidi characters reaches the terminal escaped by `TerminalSafe` (default line and script result), and the browser page as `?` through `textContent`. |
| AC-04 | The branch is read again right after each `api.git` call of any agent, and every 2 seconds for a change made outside JHarness, while the TUI runs; nothing is published or redrawn unless HEAD changed. |
| AC-05 | `session.started` carries `branch` (or null) and `detached`; `git.branch` (`branch`, `detached`, `before`) is a host event published on each change; `jharness log` shows both. |
| AC-06 | A status line script gets `s.branch` (a string, or null outside git) and `s.detached` (boolean); the example script and `docs/extensions.md` show it. |
| AC-07 | The browser view's header shows the workspace with `(BRANCH)` on the watch link (from `session.started` and `git.branch`) and the control link (also from the control state's `branch`); text only through `textContent`, no `setAttribute`, the CSP unchanged. |
| AC-08 | `GitHeadTest`, `BranchWatchTest`, `StatusLineTest`, `TuiBrowserControlTest` and `ViewerBranchTest` cover AC-01 to AC-07; `tui-tmux-check.py` sees `(master)`, the agent's switch and an outside one; `viewer-check.mjs` sees the branch in the header on both links. The user guide, `docs/extensions.md`, manual checks, D-172, Q183 and the roadmap say so. |

## Out of scope

- Dirty state, ahead/behind counts or the upstream in the line (those need `git status`).
- A separate `branch` item in `ui.statusLine`.
- Following a `.git` that is a link, and `GIT_DIR`.

## Dependencies and assumptions

- The status line (spec 042, D-080), the browser header's status (spec 115), the git operations (spec 114).

## Open questions

None.
