# Tasks 109 — Anthropic context window from the Models API

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-08

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Code
- [x] T001 `ContextProbe.anthropic` and the shared `ContextProbe.window` rules (AC-01, AC-02)
- [x] T002 `AnthropicProvider.contextWindow` and `discoverContext`: cache, notices, event (AC-02 to AC-04)
- [x] T003 `AnthropicContextTest` (AC-01 to AC-04)

## Group 2 — Docs
- [x] T004 User guide, D-142, Q153, roadmap (AC-05)

## Group 3 — Check
- [x] T005 A real session with a Claude key shows the reported window (AC-03): `1% of 1M` for claude-sonnet-5-5
- [x] T006 CI green (AC-01 to AC-04)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T001, T003, T006 |
| AC-02 | T001, T002, T003 |
| AC-03 | T002, T003, T005 |
| AC-04 | T002, T003 |
| AC-05 | T004 |
