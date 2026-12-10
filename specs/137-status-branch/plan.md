# Plan 137 — Branch in the status line

Spec: `spec.md` · Status: Draft · Created: 2026-12-10

## Approach

- `GitHead` (jharness-agent): `read(workspace)` walks up at most 64 folders to the nearest `.git`; a folder gives `.git/HEAD`, a regular file gives the `HEAD` in its `gitdir:` folder (relative to the file's folder or absolute). Attributes are read with `NOFOLLOW_LINKS`; only regular files of at most 4 KB are opened, so a FIFO is never opened. `parse` turns `ref: refs/heads/NAME` into `NAME`, another `ref:` into the ref, and a 40 or 64 hex id into its first 7 digits, detached.
- `Session`: reads HEAD before `session.started` and adds `branch` and `detached`. `gitHead()`; `checkBranch()` reads again and publishes `git.branch` only on a change; `watchBranch(every)` starts a daemon timer and a bus subscriber that runs a check on the timer's thread after each `api.call` for `git` (not on the publisher's thread, so event order holds). `close()` stops the timer.
- `EventTypes`: `git.branch` with `branch`, `detached`, `before`. `LogFormat`: `git.branch`, and `branch` in `session.started`.
- CLI: `StatusState` keeps `branch` and `detached`, applies `git.branch`, renders `NAME (BRANCH)` with `cut` (32 characters, never half a surrogate pair), and puts both in the snapshot. `StatusLine` starts from `session.gitHead()`. `Tui.run` calls `session.watchBranch(2 s)`. `BrowserControl.state` adds `branch`.
- `app.js`: top-level `jharnessWhere(w)` builds the header's place line (controls and bidi marks become `?`, 32 characters); `session.started` and `git.branch` set it, and the control state's `branch` too. `git.branch` also adds a step line.
- Examples and docs: `examples/statusline.js` and `docs/extensions.md` use `s.branch`; the user guide's Layout and `ui.statusLine` row; manual checks; D-172, Q183, roadmap.
- Checks: `tui-tmux-check.py` gets a branch check (a repository on `master`, the agent's switch, an outside switch); `viewer-check.mjs` checks the header on the watch link (`git init -b viewcheck`) and on the control link, then an outside `git symbolic-ref`.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No dependency | Yes |
| II Host owns side effects | The host reads two small files; the agent gets nothing new | Yes |
| III Untrusted | No sandbox change; the script gets the name as a string in its snapshot | Yes |
| IV No shell | No process: HEAD is read as a file | Yes |
| V Proxy | No network | Yes |
| VI Strings | `s.branch` is a string in the JSON snapshot | Yes |
| VII Safe by default | Regular files only, no links, 4 KB caps; the name escaped with `TerminalSafe` in the terminal and replaced in the browser; `textContent` only | Yes |
| VIII Events | `git.branch` and the new `session.started` fields, host-stamped | Yes |
| IX Native first | No reflection or resources; the native binary runs both manual checks | Yes |
| X Tested | `GitHeadTest`, `BranchWatchTest`, `StatusLineTest`, `TuiBrowserControlTest`, `ViewerBranchTest`, the two scripts | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Reader and watch | `jharness-agent/.../GitHead.java`, `Session.java`; `jharness-events/.../EventTypes.java` |
| Status line | `jharness-cli/.../StatusState.java`, `StatusLine.java`, `Tui.java`, `LogFormat.java` |
| Browser | `jharness-cli/.../BrowserControl.java`; `jharness-web/.../app.js` |
| Tests | `GitHeadTest`, `BranchWatchTest` (jharness-agent); `StatusLineTest`, `TuiBrowserControlTest`, `ViewerBranchTest` (jharness-cli); `scripts/tui-tmux-check.py`, `scripts/viewer-check.mjs` |
| Docs | `docs/user-guide.md`, `docs/extensions.md`, `examples/statusline.js`, `docs/manual-checks.md`, `product/decisions.md`, `product/roadmap.md` |

## Checks

- [x] `mvn -o verify`
- [x] `tui-tmux-check.py` and `viewer-check.mjs` on the native binary on Linux
- [ ] CI green

## Risks

| Risk | Response |
| --- | --- |
| A FIFO or a huge file named HEAD blocks or slows the reader | Attributes first, without following links; only regular files of at most 4 KB are opened |
| A cloned tree's `.git` file points `gitdir:` somewhere else | Only a file named `HEAD` there is read, and only a ref or a commit id comes out of it |
| A timer read every 2 seconds costs redraws | An event and a redraw only when HEAD changed |
| Spec 133 changes `app.js` | Only the header's place line and one event case change; one new top-level function |
