# Spec 165 — Instruction files in subfolders

Status: Draft · Phase: After v0.1 · Created: 2026-12-13

## Summary

Spec 144 (D-179) reads the workspace root's instruction files into the system prompt at the start. In a monorepo, `web/AGENTS.md` or `api/AGENTS.md` is never read. Now, when an agent (main or subagent) first reads, writes, lists or runs a tool in a subfolder, JHarness reads that folder's instruction files, and those of each folder between it and the root, once per agent. They go into the conversation as a labelled message with that step's result, not into the system prompt, so the prompt cache is kept. A dim step line and an `instructions.loaded` event say so; `/context` lists them; `"folderInstructions": false` turns it off.

## Roadmap items

- Instruction files in subfolders: read once per agent when it first works in a folder, as a labelled message with that step's result; the root files' checks and caps; `/context` lists them; `folderInstructions` turns it off (D-201, spec 165)

## User stories

| ID | Story | From |
| --- | --- | --- |
| — | In a monorepo, the agent working in `web/` follows `web/AGENTS.md` without my copying it to the root | User, 2026-12-13 |
| — | A subagent sent to work in `api/` gets `api/AGENTS.md` too | Same |

## Setting

| Key | Shape | Default |
| --- | --- | --- |
| `folderInstructions` | true or false; an untrusted project may set only `false` | true |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A call by an agent that reads, writes, stats, moves, deletes, lists or greps a path inside a workspace subfolder, or runs a tool with `folder`, marks the folder (a file's parent; the folder itself for a list, grep or tool). After that step the agent gets, for each marked folder and each folder between it and the root not yet looked at, the files named in the agent's profile `instructions` list (entries without a `/`) and then `JHARNESS.md`, root-most folder first. Each file goes under `# Instructions for DIR/ (PATH)`, after a note that it comes from the repository, applies to work in that folder and doesn't outrank the user. They are appended to the step's result message; the system prompt is unchanged. Read mounts and the root itself are never looked at. |
| AC-02 | The same checks as the root files: inside the workspace after symlinks, no `..`, nothing under `.jharness/`, not on the deny list, a regular file of at most 1 MiB; a refused file is listed in the event, never a stop. Each file is cut at 32 KB; one agent's folder files take at most 64 KB together until its next `/clear` or compaction. A file already in the agent's system prompt (listed as `web/AGENTS.md`) or already loaded is not loaded again. They are read in untrusted projects, as root files are. |
| AC-03 | Each folder is looked at once per agent: a later touch adds nothing. Subagents have their own record: a subagent gets the folder files it touches even when main has them, using its own profile's list. A continued subagent keeps its record. |
| AC-04 | `/clear` and a compaction (`/compact` or automatic) forget the agent's record, so the files come again on the next touch. `--resume` and `--fork` rebuild main's record from the labels in the saved conversation. |
| AC-05 | Each step that loads files emits one `instructions.loaded` per folder with `folder` (`web/`), `listed` (the names looked for), `files` (paths), `sizes` (path, chars, bytes, cut), `missing` (empty), `refused` (path, reason) and `totalChars`. The TUI prints a dim step line `▸ instructions for web/: web/AGENTS.md (1,204 chars)` at `/events steps` and `all`, with a warning per refused file; the browser view a step line. |
| AC-06 | `/context` lists the folder files main has loaded (and the talked-to subagent's), or says none yet and when they load, or that `folderInstructions` is off. |
| AC-07 | `"folderInstructions": false` turns it off: nothing is marked or loaded. The key is checked with the other settings; an untrusted project's `false` is kept (it only tightens), its `true` ignored. |
| AC-08 | JVM tests cover discovery (nested folders, several names, caps, deny list, symlinks out, `.jharness/`, untrusted), once per agent, subagents, compaction and clear, resume, the event and the TUI line; the user guide (instruction files, settings table), D-201, Q212 and the roadmap say so. |

## Out of scope

- Re-reading a folder's files when they change during the session.
- Folder files in the system prompt (they would break the prompt cache).
- Loading files from folders the agent only names inside a `git` call or a process's output.

## Dependencies and assumptions

- D-179 (instruction files), D-185 (tool `folder`), D-043 and D-011 (layered settings and trust), the deny list (spec 004).

## Open questions

None.
