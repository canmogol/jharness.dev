# Spec 122 — Skills

Status: Draft · Phase: After v0.1 · Created: 2026-12-09

## Summary

A skill is a folder of instructions for one kind of task, with optional helpers and files. Only each skill's name and description go into the system prompt; the agent reads the rest with `api.skill(NAME)` when a task matches, so many skills cost little context. It is the eighth kind of extension, and follows the same rules as the others: it only narrows, its code runs in the sandbox, a project's skills need trust, and the folder's name is the skill's.

| | Custom agent | Command | Function | Skill |
| --- | --- | --- | --- | --- |
| What it is | A role the session or a subagent runs as | A prompt the user sends | Code the agent calls | Instructions the agent reads when needed |
| In the system prompt | Its whole prompt and helpers, as that agent | No | Signature and description | Name and description |
| Who starts it | The user (`--agent`, `/a-`) or the agent (`spawnAgent`) | The user (`/c-`) | The agent's code | The agent (`api.skill`) or the user (`/s-`) |

## Roadmap items

- Skills: folders of instructions with helpers and files, listed by name and description in the system prompt, read with `api.skill`, invoked with `/s-NAME`, written with `api.saveSkill` after the user's yes

## User stories

| ID | Story | From |
| --- | --- | --- |
| US-4.1 | Repo folders define prompts, tools and optional JS | `user-stories.md` |
| — | I keep instructions for tasks that come up again (release notes, a review checklist, a deploy) without paying for them in every prompt | User, 2026-12-09 |

## Acceptance criteria

| ID | Criterion |
| --- | --- |
| AC-01 | A skill is `~/.jharness/skills/NAME/` or `.jharness/skills/NAME/` with `SKILL.md`: front matter with `description` (required, one line, 1 to 200 characters) and optional `name` (must be the folder's), then non-empty instructions; at most 64 KB. Optional `helpers.js`, at most 32 KB. The name is lower-case letters, digits and `-`, at most 40. Links (the folder, `SKILL.md`, `helpers.js`) are refused. A project skill hides a user one of the same name. At most 100 load; folders that don't are listed with the reason. |
| AC-02 | A project's skills load only in a trusted project, and the trust question names them. |
| AC-03 | The system prompt of the main agent and of each subagent lists at most 20 skills by name and description, each description cut at 120 characters; past 20 it says how many more and that `api.skills()` lists them. The body never goes into the system prompt. With no skills there is no section. `SystemPromptTest` stays under 25,000 characters. |
| AC-04 | `api.skill(NAME)` returns `{name, scope, description, path, body, files, helpers}`; `files` are the regular, non-hidden files inside the folder (no links, at most 200, 5 levels). Loading it defines its `helpers.js` before each later block of the agent that loaded it, after a custom agent's helpers; helpers that throw are named in the block's output and the block still runs. `/clear` forgets the main agent's loaded skills. `api.skills()` returns `{skills, errors}`. |
| AC-05 | `api.skill(NAME, {file})` (or `api.skill({name, file})`) returns `{name, file, text}` for a file inside the skill's folder only: no absolute path, `..`, `.`, hidden or empty parts, and no part may be a link. At most 1 MB of UTF-8 text, as `api.readFile`; the result is cut at `timeouts.outputChars` as every result. |
| AC-06 | Each successful load publishes `skill.loaded` (`name`, `scope`, and `helpers` or `file`) with a host-stamped envelope, for the agent that loaded it; each save publishes `skill.changed` (`name`, `scope`, `change`). `api.skill` and `api.skills` are `READ` operations through the gate and hooks. |
| AC-07 | `/s-NAME [ARGS]` sends `Use the skill "NAME": call api.skill("NAME") and follow it.`, then the arguments after a blank line, as a turn (to the subagent the user switched to, if any). Tab offers `/s-NAME` with the description; `/help` lists them under "Your skills"; `-p "/s-NAME args"` works; an unknown `/s-` name is an unknown command. |
| AC-08 | `api.saveSkill({name, description, body, helpers?, scope?})` writes `SKILL.md` and `helpers.js` (removed when left out; other files stay) in `.jharness/skills/NAME/` (default, trusted projects only) or `~/.jharness/skills/NAME/`. It is checked as loading would, then asked as `CONFIG` with the whole skill: no mode or saved rule skips it, an "always" answer saves no rule, plan mode refuses it. Bad requests never ask. File calls under `.jharness/skills/` stay refused and name `api.saveSkill`. |
| AC-09 | `/extensions skills` lists them as a table (Skill, Description, Where) with folders that didn't load below; `/extensions skills NAME` shows `SKILL.md` and `helpers.js`; Tab offers `skills` and the names. |
| AC-10 | `api.d.ts` documents `skills`, `skill` and `saveSkill`; their result and request types are help-only, and docs/api.md is regenerated. |
| AC-11 | `examples/.jharness/skills/release-notes/` (`SKILL.md`, `helpers.js`, `template.md`) loads and works in a test; docs/extensions.md quotes it. |
| AC-12 | docs/extensions.md, the user guide, the README and `api.help("jharness")`, `/help`, D-157, Q168 and the roadmap describe skills. |

## Out of scope

- `api.deleteSkill`, and the agent writing a skill's other files (the user adds them by hand).
- Running `/s-` from the browser view's Commands panel.
- Installing skills from a git URL (roadmap: "Extensions installed from a git URL").
- A setting for the listing's caps (20 skills, 120 characters); the limits are constants, like functions' (D-112).

## Dependencies and assumptions

- The function library's loading (D-112) and the custom agents' store (D-113) are the models for loading and saving.

## Open questions

None.
