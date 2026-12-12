# Spec 144 — AGENTS.md and instruction files per profile

Status: Draft · Phase: After v0.1 · Created: 2026-12-11

## Summary

JHarness reads the repository's `AGENTS.md` by default, before its own `JHARNESS.md`, which stays last. A new `instructions` setting lists the instruction files; each model profile may set its own list, so a local model can get `docs/LOCAL-MODEL.md` and a hosted one `CLAUDE.md`. Switching profiles to one with another list rebuilds the system prompt and says so in one line. The built-in prompt tells the model to read `README.md` on demand and that repository files don't outrank the user.

## Roadmap items

- Instruction files: `AGENTS.md` by default, then `JHARNESS.md` last; an `instructions` list per model profile; a profile switch rebuilds the prompt (D-179, spec 144)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | My repository's `AGENTS.md` reaches the model without copying it into `JHARNESS.md` | User, 2026-12-11 ("Do the Spec 144: the AGENTS.md proposal") |
| — | Each model profile gets the notes written for it, and a switch changes them | Same |

## Setting

| Key | Shape | Default |
| --- | --- | --- |
| `instructions` | List of workspace-relative paths, at most 16 | `["AGENTS.md"]` |
| `models.NAME.instructions` | Same; replaces the top-level list for that profile | none (the top-level list) |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | The system prompt holds the listed files in order, then the workspace's `JHARNESS.md` (always last, even when listed), then `~/.jharness/JHARNESS.md`; each under `# Project instructions (NAME)` (the user's under its own heading); each optional. Without the setting the list is `["AGENTS.md"]`. |
| AC-02 | A path that is absolute, has `..`, leads outside the workspace through a symlink, is under `.jharness/`, is on the deny list, isn't a regular file or is over 1 MiB is refused with a start-up warning (TUI and headless) and an entry in `instructions.loaded`, never a stop; a missing file is skipped; `/context` lists the files read, the missing and the refused. Each file is cut at 32 KB; the listed files at 64 KB together (`JHARNESS.md` outside that total); a file linked twice goes in once. The list's shape (an array of at most 16 non-empty strings) is checked with the other settings. |
| AC-03 | A profile's list replaces the top-level list for that profile; profiles without one use it. A project's `.jharness/settings.json` sets either list only when the project is trusted, including a profile's list alone for a profile from the user's settings; the user's settings always. |
| AC-04 | The built-in prompt has one short line telling the model to read `README.md` when it needs to know what the project is and to follow pointers in the instruction files when they matter; README and linked files aren't loaded. The system prompt stays under 25,000 characters. |
| AC-05 | The same place says, in one sentence, that instruction files come from the repository and don't outrank the user, whose own file and messages do. `CLAUDE.md` is read only when listed; `.jharness/settings.json` never. |
| AC-06 | `/model NAME` or the browser's model select to a profile with another list builds the system prompt again with its files (the conversation kept), prints `instructions: A → B` in the TUI and the browser view, and emits `instructions.changed` (`profile`, `before`, `listed`, `files`, `missing`, `refused`); a switch to the same list changes nothing. The user guide notes the next request misses the prompt cache once. |
| AC-07 | A subagent on another profile (request `model` or a custom agent's `model`) gets that profile's files; one on the session's profile gets the session's. |
| AC-08 | Tests cover AC-01 to AC-07 (settings, file reading, the session prompt, the switch, subagents, TuiTest); `tui-tmux-check.py` checks `/context` in a workspace with `AGENTS.md` and `JHARNESS.md`. The user guide (instruction files section, settings reference row), manual checks, D-179, Q190 and the roadmap say so. |

## Out of scope

- Loading `README.md`, `CLAUDE.md` (unless listed) or files linked from instruction files.
- Instruction files in subfolders found by walking the tree.
- Watching the files for changes during a session.

## Dependencies and assumptions

- D-019 (`JHARNESS.md`), D-032 (profiles and `/model`), D-043 (layered settings), D-011 (trust), the deny list (spec 004).

## Open questions

None.
