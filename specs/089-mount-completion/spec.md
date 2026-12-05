# Spec 089 — Folders for /mount, and Tab that doesn't guess

Status: Done · Phase: After v0.1 · Created: 2026-12-05

## Summary

`/mount` needs an absolute folder, but Tab offered nothing after it, so the path had to be typed whole. Now Tab offers folders: those next to the project, then `~/` and `/`, and from there each folder's subfolders. And `/.` with Tab listed every command under "original" and "others": JLine's typo matching, on by default, treats a word as matching a choice that is one or two edits away, and `/.` is one edit from `/a`, `/c` and every other start. Tab now offers only what starts with the typed text.

## Roadmap items

- Tab offers folders after `/mount`, and no longer guesses at typos (D-122)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | After `/mount`, Tab shows folders next to the project, under `~` or under `/`, and goes on into the chosen one | User, 2026-12-05 |
| — | `/.` and Tab doesn't list every command | User, 2026-12-05 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | Tab after `/mount ` offers the folders next to the workspace as absolute paths, then `~/` and `/`. `~` becomes `~/`. |
| AC-02 | After `~/…` or `/…`, Tab offers the folders in the typed folder whose names start with the text after the last `/`, each ending with `/` and no space, so Tab goes on into it. Files, the workspace and `~/.jharness` never show; hidden folders show only once a dot is typed. At most 500. |
| AC-03 | A folder name with a space works: Tab writes it as `\ `, and `/mount` reads it back as a space. |
| AC-04 | Tab offers only choices that start with the typed text: `/.` offers nothing. |
| AC-05 | Tests cover AC-01 to AC-04; the full build passes on Linux and macOS; docs: user guide, D-122, Q133, roadmap. |

## Out of scope

- **`--user` and `--session` after the path.** A path with spaces is several words, so Tab can't tell where it ends.
- **Folders for other commands.** `/unmount` already offers the mounts.

## Dependencies and assumptions

- D-115 (mounts), spec 041 (Tab choices).

## Open questions

None.
