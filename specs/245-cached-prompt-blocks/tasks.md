# Tasks 245 — The system prompt in cached blocks

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-27

- [x] T001 The tests, failing: blocks and their order against today's sections, block 1 in two unlike projects, the shared blocks of a subagent (AC-01 to AC-03)
- [x] T002 The tests, failing: marks with the cache on, off and at 1 hour, never more than 4; a one-off request unchanged; one message for `openai-compatible` (AC-04 to AC-06)
- [x] T003 `systemprompt.ts` and the template give blocks; session, subagents and reload use them (AC-01 to AC-03, AC-07)
- [x] T004 The request type and both providers (AC-04 to AC-06)
- [x] T005 Estimates, `/context`, the body log, `/model` and `/extensions reload` (AC-07)
- [x] T006 Documents: user guide, extensions guide where it speaks of the cache (AC-10)
- [x] T007 Independent review; CI on all systems
- [x] T008 One live eval with both models: tasks solved, tokens read from the cache by first subagents and by sessions that follow another (AC-08, AC-09); after it four blocks instead of three, and a small second run
