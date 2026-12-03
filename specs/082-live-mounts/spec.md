# Spec 082 — Mounts without a restart

Status: Done · Phase: After v0.1 · Created: 2026-12-02

## Summary

A read-only mount lets the agent read a folder outside the workspace (D-041). Adding one meant editing `.jharness/settings.json` by hand and restarting JHarness. This spec adds `/mount PATH` and `/unmount PATH`, which change the session's mounts at once and save the change, and `api.requestMount`, with which the model asks the user for a folder it needs. The user decides every mount: the model only asks, and a mount still only lets files be read.

## Roadmap items

- Mounts without a restart: `/mount`, `/unmount`, `api.requestMount` (D-115)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Add a read-only folder for the agent without editing settings or restarting | User request, 2026-12-02 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | `/mount PATH` makes a folder readable at once: reads, `listFiles`, `grep` and `readContext().mounts` see it in the next block. It's saved in the project's `.jharness/settings.json` when the project is trusted, else it lasts this session; `--user` saves it in `~/.jharness/settings.json`, `--session` keeps it for this session. A saved file keeps its other settings; it's written atomically and never through a link. |
| AC-02 | A mount is an absolute folder that exists (`~/` is expanded for the user). It is refused for `/`, the home folder or a folder holding it, a folder in the workspace, `~/.jharness` and anything in it; a project that isn't trusted can't save one in its own settings. The deny list applies inside mounts as before. A read through a link to a mounted folder (macOS's `/var` is `/private/var`) finds its mount, since mounts are kept as real paths. |
| AC-03 | `/mount` lists the mounts as a table (Mount, Saved in); `/unmount PATH` removes one now and from every settings file that lists it; Tab offers the mounts. |
| AC-04 | Each change publishes `files.mount_changed` (`path`, `scope`, `change`, `by`), and the main agent's next message carries a one-line note (`[The user mounted /x read-only: read files there by their absolute path.]`). |
| AC-05 | `api.requestMount({path, reason})` checks the request as `/mount` would, then always asks the user as a `CONFIG` change, showing the path, where it's saved and the reason; no mode or saved rule allows it, plan mode refuses it, `-p` denies it. After a yes it's added like `/mount` with the default scope. A read of an absolute path outside the workspace and every mount names `api.requestMount` in its error. |
| AC-06 | Tests cover AC-01 to AC-05; the full build passes on Linux and macOS; docs: user guide, api reference, D-115, Q126, roadmap. |

## Out of scope

- **Writable mounts.** Mounts stay read-only (D-041).
- **Mounts for build tools' OS sandbox.** Tools run in the workspace; mounts are for the agent's reads.
- **Changing other settings live.** Only mounts.

## Dependencies and assumptions

- D-011, D-041, D-102; specs 011, 069.

## Open questions

None. The user asked for it on 2026-12-02 and accepted the recommended options while away: the user changes mounts, the model only asks.
