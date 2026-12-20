# Tasks 206 — Logging model-call bodies

Spec: `spec.md` · Plan: `plan.md` · Created: 2026-12-20

Format: `- [ ] T### [P] description (AC-xx)`. `[P]` = can run in parallel with other `[P]` tasks in the same group.

## Group 1 — Security tests first
- [x] T001 `BodyLogTest`: headers, URL, body and stream redaction (Anthropic and OpenAI-compatible keys, keys in URLs, JSON-escaped and across the cut); mode 0600 at creation; a planted link refused; an existing file wider than 0600 refused; both caps (AC-03, AC-04, AC-05)
- [x] T002 `BodyLogSettingsTest`: off by default; `logBodies` values; a project's settings refused; the flag (AC-01)
- [x] T003 [P] `BodyLogAgentTest`: `api.readFile` of the body log refused with the home folder as the workspace; children don't see it (AC-08)

## Group 2 — The log
- [x] T004 `BodyLog`: lines, ids, the writer thread, caps, notices, redaction (AC-03, AC-04, AC-05)
- [x] T005 `ModelProfile.logBodies`, `ModelProfiles`, `Settings.layered`, `Settings.withModels`, `--log-model-bodies` (AC-01)
- [x] T006 `HttpProvider`: request and response lines, `bodyId` on `model.request` and `model.response`; `ContextProbe` lookups; `SystemOneReviewer` (AC-02, AC-03, AC-06)
- [x] T007 `Session`: opens the log, hands it to providers, subagents and switches; `bodyLog` on `session.started` and `session.model_changed`; notices; the deny glob (AC-02, AC-06, AC-08)
- [x] T008 `ModelBodyLogTest`: replayed Anthropic and OpenAI-compatible exchanges logged exactly, keys redacted; a retry as two attempts; a cancelled and a failed stream; lookups; off by default (AC-02, AC-03, AC-04, AC-09)

## Group 3 — What the user sees
- [x] T009 `jharness log --bodies`, the body log in the list and above the timeline; TUI start line, browser step, `/model` row (AC-06, AC-07)
- [x] T010 `LogBodiesTest`, line tests (AC-06, AC-07, AC-09)

## Group 4 — Docs and checks
- [x] T011 `docs/user-guide.md` (model section, settings table, troubleshooting, the deny list), `docs/testing/threat-model.md`, event contract, roadmap row (AC-10)
- [x] T012 Module tests, `ThreatModelTest`, `EventContractTest`, `ArchitectureTest`, `DocsTest` (AC-01–AC-10)
- [x] T013 CI green: all 24 checks passed on #338

## Group 5 — Review fixes (#338)
- [x] T014 F1: a key split across stream events (Anthropic text, thinking and tool input; OpenAI content, reasoning and tool arguments; 3 pieces; at an escape; data lines that aren't JSON) redacted in every piece; test first in `BodyLogTest`; user guide and T-70 wording (AC-04)

- [x] T015 R1: one cursor through the spans, so the split-key pass is linear; test first (`BodyLogTest#aFullStreamOfSplitKeysRedactsQuickly`, 40 s before) (AC-04, AC-05)
- [x] T016 R2: user guide, T-70 and plan say exactly what is guaranteed, and the limit (AC-04, AC-10)

## Traceability

| AC | Tasks |
| --- | --- |
| AC-01 | T002, T005 |
| AC-02 | T006, T007, T008 |
| AC-03 | T001, T004, T006, T008 |
| AC-04 | T001, T004, T008, T014 |
| AC-05 | T001, T004 |
| AC-06 | T006, T007, T009, T010 |
| AC-07 | T009, T010 |
| AC-08 | T003, T007 |
| AC-09 | T001, T002, T003, T008, T010 |
| AC-10 | T011 |
