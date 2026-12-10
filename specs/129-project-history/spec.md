# Spec 129 — Prompt history per project

Status: Draft · Phase: After v0.1 · Created: 2026-12-10

## Summary

The TUI keeps one prompt history for every project, `~/.jharness/history`, so Up in one project shows prompts typed in another, and a busy project pushes the others' lines out of JLine's limit. Each project now keeps its own history in `~/.jharness/projects/<folder>/history`, next to its saved approvals, with the same folder name as its sessions. The old shared file is left alone.

## Roadmap items

- TUI prompt history per project, in `~/.jharness/projects/<folder>/history`; the old shared file is left alone (D-163, spec 129)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Up in a project shows what I typed in that project, not in another | User, 2026-12-10 ("keep a history file per project, as sessions are") |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The interactive TUI reads and writes its prompt history in `~/.jharness/projects/<folder>/history`, where `<folder>` is `SessionLog.projectFolder(workspace)`, as for `sessions/`, `checkpoints/` and `permissions.json`. |
| AC-02 | A missing folder on the way is made with mode 0700; the file is made with 0600, and an existing file is set to 0600. JLine's history limits don't change. |
| AC-03 | A line sent in one project isn't in another project's history, and Up there doesn't show it. Answers to questions (trust, approvals) stay out of history, as before. |
| AC-04 | `~/.jharness/history` isn't created, read, changed, deleted or migrated. |
| AC-05 | `ProjectHistoryTest` covers AC-01 to AC-04 with a temporary home; the tmux checks pass with the native binary. The user guide (the TUI section, the troubleshooting table with `rm ~/.jharness/history`, the `~/.jharness` table), D-163, Q174 and the roadmap say so. |

## Out of scope

- Moving or splitting the old shared file: its lines record no project.
- A setting for the history's size or place.
- History for `jharness -p` (it has no prompt).

## Dependencies and assumptions

- `SessionLog.projectFolder` (sessions per project); `ProjectRules` already uses `projects/<folder>/`.

## Open questions

None.
