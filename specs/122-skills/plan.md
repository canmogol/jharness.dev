# Plan 122 — Skills

Spec: `spec.md` · Status: Draft · Created: 2026-12-09

## Approach

- **Loading (AC-01 to AC-03).** `SkillLibrary` reads both folders as `FunctionLibrary` does: again when a `SKILL.md` or `helpers.js` changed. Front matter is parsed like a command's. `prompt()` builds the capped section; `Session` and `SubagentRunner` append it after the functions' section. `projectSkills(ws)` lists folders for the trust question without reading them.
- **The api (AC-04 to AC-06, AC-08).** `HostApi.skills`, `skill`, `saveSkill` go through `Planning` (as commands, agents and functions do) to `PlanState`, which holds the library and `SkillStore`. `skill` is a `READ`; `saveSkill` a `CONFIG` change, as `saveAgent`. `SkillLibrary.load` records the helpers per agent; `AgentIsolate.useSkillHelpers` evaluates each as its own source after the agent's helpers.
- **Paths (AC-05).** Each part of the requested path is checked with `NOFOLLOW_LINKS` before it is joined; the size and UTF-8 checks match `readFile`.
- **The user's side (AC-07, AC-09).** `CommandRouter` and `Main -p` turn `/s-NAME` into the prompt; `Completion` offers the names; `Session.extensions("skills")` feeds the table.
- **Prompt budget (AC-03, AC-10).** The prompt was 24,996 characters before, 4 under the limit. Five rarely needed result types (`ContextJson`, `DeleteFolderResultJson`, `ModelsJson`, `StatJson`, `MoveResultJson`) and the four skill types move behind `api.help`: 24,637 after, with three new methods.

## Constitution check

| Article | Answer | Pass |
| --- | --- | --- |
| I One binary | No process or dependency | Yes |
| II Host owns side effects | Reads and writes in Java host code, each `api` call through the gate | Yes |
| III Untrusted | Helpers run in the agent's own isolate, with its limits; no sandbox change | Yes |
| IV No shell | No process | Yes |
| V Proxy | No network | Yes |
| VI Strings | `api.skill` returns JSON strings; helpers are source text | Yes |
| VII Safe by default | A skill approves nothing; saves always ask as `CONFIG`; project skills need trust | Yes |
| VIII Events | `skill.loaded`, `skill.changed`, and `api.call` and `permission.decided` for each call | Yes |
| IX Native first | No dependency; no reflection | Yes |
| X Tested | `SkillsTest` (trust, links, `..`, sizes, approval, events, budget), `TuiTest.skills`, `MainTest.headlessSkill`, `SystemPromptTest`, `ApiDocsTest` | Yes |
| XI Spec first | This spec | Yes |

## Design

| Piece | Where |
| --- | --- |
| Loading, listing, reading, helpers | `jharness-agent/.../SkillLibrary.java` |
| Saving | `jharness-agent/.../SkillStore.java`, `PlanState.java` |
| The api | `jharness-sandbox/.../HostApi.java`, `Planning.java`, `AgentIsolate.java`, `api.d.ts` |
| Wiring | `Session.java`, `SubagentRunner.java` |
| Events | `EventTypes.java`, `LogFormat.java` |
| TUI and `-p` | `CommandRouter.java`, `Completion.java`, `TuiCommands.java`, `TrustQuestions.java`, `Main.java`, `Tui.java` |
| Example | `examples/.jharness/skills/release-notes/` |

## Checks

- [x] `mvn -o -q verify`
- [x] CI green

## Risks

| Risk | Response |
| --- | --- |
| A repository's skill steers the model | Project skills need trust, and the trust question names them; a skill approves nothing |
| A link inside a skill reads a file outside it | Every part of the path is checked for links; the listing skips them |
| Many skills crowd the prompt | 20 listed, 120 characters each; the rest through `api.skills()` |
| Two skills' helpers define the same function | The one loaded last wins, as with any later definition in JS |
