# Tasks 122 — Skills

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-09

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `SkillLibrary`: folders, front matter, limits, links, precedence, trust, `projectSkills` (AC-01, AC-02)
- [x] T002 `SkillLibrary.prompt` with the caps; main and subagent prompts (AC-03)
- [x] T003 `api.skills`, `api.skill` with files and helpers per agent; `AgentIsolate.useSkillHelpers`; `/clear` forgets (AC-04, AC-05)
- [x] T004 `skill.loaded` and `skill.changed` events; `EventTypes`, `LogFormat` (AC-06)
- [x] T005 `SkillStore` and `api.saveSkill` as `CONFIG`; the file-call hint (AC-08)
- [x] T006 `/s-NAME`, Tab, `/help`, `-p`; `/extensions skills`; the trust question (AC-02, AC-07, AC-09)
- [x] T007 `api.d.ts`, help-only types, docs/api.md (AC-03, AC-10)

## Group 2 — Tests
- [x] T008 `SkillsTest`: loading, trust, the capped prompt, files and escapes, sizes, helpers, events, saves, plan mode, subagents (AC-01 to AC-08)
- [x] T009 `TuiTest.skills`, `MainTest.headlessSkill`, `argumentChoices` (AC-02, AC-07, AC-09)
- [x] T010 `ApiDocsTest`, `ApiReferenceTest`, `SystemPromptTest` with the new methods and types (AC-03, AC-10)

## Group 3 — Example and docs
- [x] T011 `examples/.jharness/skills/release-notes/` and `SkillsTest.theExampleWorks` (AC-11)
- [x] T012 docs/extensions.md, user guide, README, `guide.md`, `/help` (AC-12)
- [x] T013 D-157, Q168, roadmap (AC-12)

## Group 4 — Check
- [x] T014 CI green

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T008 |
| AC-02 | T001, T006, T008, T009 |
| AC-03 | T002, T007, T008, T010 |
| AC-04 | T003, T008 |
| AC-05 | T003, T008 |
| AC-06 | T004, T008 |
| AC-07 | T006, T009 |
| AC-08 | T005, T008 |
| AC-09 | T006, T009 |
| AC-10 | T007, T010 |
| AC-11 | T011 |
| AC-12 | T012, T013 |
