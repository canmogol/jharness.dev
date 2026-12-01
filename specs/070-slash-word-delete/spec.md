# Spec 070 — Option+Backspace stops at `/`

Status: In progress · Phase: P4 · Created: 2026-12-01

## Summary

On `/mode ask`, Option+Backspace (Alt+Backspace) deleted `ask`, then `/mode` at once. The user wants it to stop at `/`: `ask`, then `mode`, then `/`. JLine counted `/` as part of a word; it no longer does, so paths go one folder at a time too.

Decision D-103.

## Roadmap items

- Option+Backspace stops at `/` (user request, 2026-12-01)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | Delete a command's name and keep the `/` to pick another | User request, 2026-12-01 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | On `/mode ask`, Alt+Backspace (ESC DEL, what Option+Backspace sends on a Mac with Option as Meta) leaves `/mode `, then `/`, then nothing. `@src/main/App.java` loses `App.java`, then `main/`, then `src/`. Alt+B and Alt+F move by the same words. |
| AC-02 | A lone `/` shows nothing by itself; Tab lists the commands, as before. |
| AC-03 | User guide, D-103, Q112, roadmap. |

## Out of scope

- Showing the command list as soon as the input is `/` (the user chose to keep it on Tab).
- Ctrl-W, which deletes back to a space, as in shells.

## Dependencies and assumptions

- Specs 009 (keys), 024 (`/` and Tab).

## Open questions

None. The user chose on 2026-12-01 to keep the list on Tab.
